import { redactSecrets } from '../../security/redact.js';
import { responseNotice, type ResponseText, type ResponseState } from '../../../shared/chat/responses.js';
import { messageChunks, TelegramApiError, type TelegramMessage } from './api.js';
import { formattedChunks, telegramAnswer, type TelegramEntity, type TelegramFigure } from './format.js';
import type { TelegramReply } from './gateway.js';

type Part={text:string;entities:TelegramEntity[]};
type Send=(method:string,payload:Record<string,unknown>,signal?:AbortSignal)=>Promise<TelegramMessage|undefined>;
interface Slot {id:number;part:Part;}
interface Draft {response:ResponseText;slots:Slot[];}

export function streamedAnswer(text:string,figures?:readonly TelegramFigure[]):Part[] {
  let body='';const entities:TelegramEntity[]=[];
  for(const part of telegramAnswer(text,figures)){
    if(body)body+='\n\n';
    if(part.kind==='figure')body+=`[${part.caption.split(' · ')[0]}]`;
    else {const offset=body.length;body+=part.text;entities.push(...part.entities.map(entity=>({...entity,offset:offset+entity.offset})));}
  }
  return formattedChunks(body,entities);
}

export class TelegramResponseStream {
  private drafts=new Map<string,Draft>();
  private timer?:ReturnType<typeof setTimeout>;
  private pending?:Promise<void>;
  private closed=false;
  private dirty=false;
  private failure?:unknown;
  private finalized=false;
  private lastSent=0;
  constructor(private send:Send,private signal:AbortSignal,private intervalMs=1000,private onError:(error:unknown)=>void=()=>{}){}
  update(response:ResponseText):void {
    if(this.closed||this.signal.aborted||this.failure)return;
    const text=redactSecrets(response.text);if(!text.trim())return;
    const draft=this.drafts.get(response.id)??{response,slots:[]};
    draft.response={...response,text};this.drafts.set(response.id,draft);this.dirty=true;this.schedule();
  }
  private schedule():void {
    if(this.timer||this.pending||!this.dirty||this.closed||this.failure)return;
    this.timer=setTimeout(()=>{this.timer=undefined;void this.flush().catch(()=>{});},Math.max(0,this.lastSent+this.intervalMs-Date.now()));
  }
  private async write(draft:Draft,parts:Part[],signal?:AbortSignal):Promise<void> {
    for(const [index,part] of parts.entries()){
      signal?.throwIfAborted();const slot=draft.slots[index];
      if(slot&&JSON.stringify(slot.part)===JSON.stringify(part))continue;
      const method=slot?'editMessageText':'sendMessage',payload={...(slot?{message_id:slot.id}:{}),text:part.text,entities:part.entities,link_preview_options:{is_disabled:true}};
      let result:TelegramMessage|undefined;
      try{result=await this.send(method,payload,signal);}
      catch(error){
        signal?.throwIfAborted();
        if(!(error instanceof TelegramApiError)||error.code!==400||!part.entities.length)throw error;
        result=await this.send(method,{...payload,entities:[]},signal);
      }
      const id=slot?.id??result?.message_id;
      if(!Number.isSafeInteger(id))throw new Error('Telegram did not return the live reply ID. Check PiKins for the answer.');
      draft.slots[index]={id:id!,part};
    }
    while(draft.slots.length>parts.length){const slot=draft.slots.pop()!;await this.send('deleteMessage',{message_id:slot.id},signal);}
  }
  async flush():Promise<void> {
    clearTimeout(this.timer);this.timer=undefined;
    if(this.pending)return this.pending;
    if(this.closed||this.signal.aborted||this.failure||!this.dirty)return;
    this.dirty=false;
    this.pending=(async()=>{
      for(const draft of this.drafts.values()){
        const response={...draft.response},notice=responseNotice(response.state),text=response.text+(notice?'\n\n'+notice:'');
        const parts=response.state==='streaming'?messageChunks(text).map(text=>({text,entities:[]})):streamedAnswer(text);
        await this.write(draft,parts,this.signal);
      }
      this.lastSent=Date.now();
    })().catch(error=>{if(!this.signal.aborted){this.failure=error;this.onError(error);}throw error;}).finally(()=>{this.pending=undefined;this.schedule();});
    return this.pending;
  }
  async finish(reply:TelegramReply):Promise<boolean> {
    this.closed=true;clearTimeout(this.timer);this.timer=undefined;
    await this.pending?.catch(()=>{});this.signal.throwIfAborted();if(this.failure)throw this.failure;
    const drafts=[...this.drafts.values()];if(!drafts.length)return false;
    const last=drafts.at(-1)!,text=redactSecrets(typeof reply==='string'?reply:reply.text),figures=typeof reply==='string'?undefined:reply.docfoo.figures;
    last.response={...last.response,text,state:'done'};
    for(const draft of drafts){
      const notice=responseNotice(draft.response.state);
      await this.write(draft,streamedAnswer(draft.response.text+(notice?'\n\n'+notice:''),draft===last?figures:undefined),this.signal);
    }
    this.finalized=true;return true;
  }
  async interrupt(state:Extract<ResponseState,'stopped'|'failed'>):Promise<void> {
    this.closed=true;clearTimeout(this.timer);this.timer=undefined;await this.pending?.catch(()=>{});
    if(this.finalized)return;
    const draft=[...this.drafts.values()].at(-1);if(!draft)return;
    const slot=draft.slots.at(-1);if(!slot)return;
    const notice=responseNotice(state);
    if(slot.part.text.includes(notice))return;
    await this.send('editMessageText',{message_id:slot.id,text:slot.part.text+'\n\n'+notice,entities:slot.part.entities,link_preview_options:{is_disabled:true}}).catch(()=>{});
  }
  dispose():void {this.closed=true;clearTimeout(this.timer);this.timer=undefined;}
}
