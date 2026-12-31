import type { Handoff, Message, QnaBatch } from '../../shared/contracts/ipc.js';
import { isDocfoo } from '../../shared/docfoo/docfoo.js';
import type { SubagentProgress } from '../../shared/agents/subagent-progress.js';
import type { SubagentSetup } from '../../shared/agents/subagent-setup.js';

const browserTools=new Set(['get_state','navigate','read_page','list_page_images','wait_for','click','type','key_press','screenshot','scroll','hover','back','forward','reload']);
export interface ConversationEntry {
  key:string;
  kind:'day'|'user'|'assistant'|'browser'|'routine'|'qna'|'collaboration'|'images'|'files'|'subagent'|'subagent_setup'|'delivery';
  subagentSetup?:SubagentSetup;
  subagent?:SubagentProgress;
  exchanges?:Handoff[];
  qna?:QnaBatch;
  message?:Message;
  label?:string;
  steps?:Message[];
}
export function conversationEntries(botId:string,messages:Message[],browserUrl?:string,pending:QnaBatch[]=[],collaborations:Handoff[]=[],subagents:SubagentProgress[]=[],setups:SubagentSetup[]=[]):ConversationEntry[]{
  const result:ConversationEntry[]=[];let day='';
  let latestTurn=-1;for(let i=0;i<messages.length;i++)if(messages[i]?.role==='user'||messages[i]?.role==='routine')latestTurn=i;
  let browserEntry:ConversationEntry|undefined;
  const seenExchanges=new Set<string>();
  const assistantTimes=new Map<number,number>();
  for(let i=0;i<messages.length;i++){
    const message=messages[i]!;
    if(message.role==='compaction')continue;
    if(message.role==='tool'){
      if(i>=latestTurn&&/^https?:\/\//i.test(browserUrl??'')&&browserTools.has(message.toolName??'')){
        if(!browserEntry){browserEntry={key:`${botId}:browser:${messages[latestTurn]?.id??latestTurn}`,kind:'browser',steps:[]};result.push(browserEntry);}
        browserEntry.steps!.push(message);
      }
      continue;
    }
    if(message.role==='collaboration'&&message.collaborationId&&seenExchanges.has(message.collaborationId))continue;
    if(message.time){const date=new Date(message.time).toDateString();if(date!==day){
      result.push({key:`${botId}:day:${message.id??i}`,kind:'day',label:date===new Date().toDateString()?`Today · ${new Date(message.time).toLocaleTimeString([], {hour:'numeric',minute:'2-digit'})}`:new Date(message.time).toLocaleString([], {dateStyle:'medium',timeStyle:'short'})});day=date;
    }}
    if(message.role==='subagent_setup'){
      if(message.subagentSetup){const key=`${botId}:setup:${message.subagentSetup.id}`,existing=result.find(entry=>entry.key===key);if(existing){existing.subagentSetup=message.subagentSetup;existing.message=message;}else result.push({key,kind:'subagent_setup',subagentSetup:message.subagentSetup,message});}
    }else if(message.role==='subagent'){
      if(message.subagent){const key=`${botId}:subagent:${message.subagent.id}`,existing=result.find(entry=>entry.key===key);if(existing){existing.subagent=message.subagent;existing.message=message;}else result.push({key,kind:'subagent',subagent:message.subagent,message});}
    }else if(message.role==='collaboration'){
      const exchange=collaborations.find(item=>item.id===message.collaborationId),key=`${botId}:collaboration:${exchange?.id??message.id??i}`;
      const previous=result.at(-1),last=previous?.exchanges?.at(-1);
      if(exchange&&previous?.kind==='collaboration'&&last&&(last.threadId??last.id)===(exchange.threadId??exchange.id))previous.exchanges!.push(exchange);
      else result.push({key,kind:'collaboration',message,exchanges:exchange?[exchange]:[],label:message.text||'Teammate exchange'});
      if(exchange)seenExchanges.add(exchange.id);
    }else if(message.role==='qna'){
      if(message.qna?.botId===botId)result.push({key:`${botId}:qna:${message.qna.id}`,kind:'qna',qna:message.qna});
    }else {
      let identity=message.id??i;
      if(message.role==='assistant'&&!message.id&&!isDocfoo(botId)&&message.time!==undefined){
        const occurrence=assistantTimes.get(message.time)??0;assistantTimes.set(message.time,occurrence+1);
        identity=`assistant:${message.time}${occurrence?':'+occurrence:''}`;
      }
      result.push({key:`${botId}:message:${identity}`,kind:message.role,message});
    }
  }
  for(const progress of subagents){
    const key=`${botId}:subagent:${progress.id}`,existing=result.find(entry=>entry.key===key);
    if(existing){existing.subagent=progress;continue;}
    let index=result.length;
    for(let i=result.length-1;i>=0;i--){const at=result[i]?.message?.time??result[i]?.subagent?.startedAt;if(at!==undefined&&at<=progress.startedAt){index=i+1;break;}}
    result.splice(index,0,{key,kind:'subagent',subagent:progress});
  }
  for(const setup of setups){
    if(setup.botId!==botId)continue;
    const key=`${botId}:setup:${setup.id}`,existing=result.find(entry=>entry.key===key);
    if(existing){existing.subagentSetup=setup;continue;}
    let index=result.length;
    for(let i=result.length-1;i>=0;i--){const at=result[i]?.message?.time??result[i]?.subagent?.startedAt??result[i]?.subagentSetup?.createdAt;if(at!==undefined&&at<=setup.createdAt){index=i+1;break;}}
    result.splice(index,0,{key,kind:'subagent_setup',subagentSetup:setup});
  }
  for(const batch of pending){
    if(batch.botId!==botId||batch.status!=='pending'||result.some(entry=>entry.qna?.id===batch.id))continue;
    const anchor=batch.afterMessageTime??batch.turnTime;
    let index=result.length;
    if(anchor!==undefined){for(let i=result.length-1;i>=0;i--)if(result[i]?.message?.time!==undefined&&result[i]!.message!.time!<=anchor){index=i+1;break;}}
    result.splice(index,0,{key:`${botId}:qna:${batch.id}`,kind:'qna',qna:batch});
  }
  return result;
}
