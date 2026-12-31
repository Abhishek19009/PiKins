import type { AgentSessionEvent } from '@earendil-works/pi-coding-agent';
import type { Message } from '../../shared/contracts/ipc.js';
import type { ResponseText } from '../../shared/chat/responses.js';
import { redactSecrets, redactStreamingText } from '../security/redact.js';

export class AssistantResponses {
  revision = 0;
  private drafts = new Map<string,Message>();
  private sequence = 0;
  draft(botId:string):Message|null { return this.drafts.get(botId) ?? null; }
  clear(botId:string):void { if(this.drafts.delete(botId))this.revision++; }
  set(botId:string,response:ResponseText,collaborationId?:string):void {
    this.drafts.set(botId,{id:response.id,text:response.text,time:response.time,role:'assistant',responseState:response.state,...(collaborationId?{collaborationId}:{})});this.revision++;
  }
  update(botId:string,event:AgentSessionEvent,collaborationId?:string):ResponseText|undefined {
    if(event.type!=='message_start'&&event.type!=='message_update'&&event.type!=='message_end'||event.message.role!=='assistant')return;
    if(event.type==='message_update'&&!['text_delta','text_end'].includes(event.assistantMessageEvent.type))return;
    const message=event.message,previous=this.drafts.get(botId);
    if(event.type==='message_start'&&(message.stopReason==='error'||message.stopReason==='aborted'))return;
    const interrupted=event.type==='message_end'&&(message.stopReason==='error'||message.stopReason==='aborted');
    const text=interrupted?(previous?.text??''):(event.type==='message_end'?redactSecrets:redactStreamingText)(message.content.filter(part=>part.type==='text').map(part=>part.text).join('\n'));
    const id=previous&&(interrupted||previous.time===message.timestamp&&event.type!=='message_start')?previous.id!:`response:${botId}:${message.timestamp}:${++this.sequence}`;
    const state=event.type==='message_end'?(message.stopReason==='error'?'failed':message.stopReason==='aborted'?'stopped':'done'):'streaming';
    if(state==='streaming'&&!text.trim()){this.clear(botId);return;}
    if(previous?.id===id&&previous.text===text&&previous.responseState===state)return;
    const draft:Message={id,role:'assistant',text,time:interrupted?previous?.time??message.timestamp:message.timestamp,responseState:state,...(collaborationId?{collaborationId}:{})};
    if(text.trim()){this.drafts.set(botId,draft);this.revision++;}
    else this.clear(botId);
    return {id,text,state,time:draft.time!};
  }
}
