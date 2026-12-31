import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { AssistantResponses } from '../dist/main/chat/assistant-responses.js';
import { ResponseFlow } from '../dist/renderer/chat/response-flow.js';
import { transcriptMessages } from '../dist/main/chat/messages.js';
import { retainedBranch } from '../dist/main/backup/backup-content.js';
import { PARTIAL_RESPONSE } from '../dist/shared/chat/responses.js';
import { ViewUpdates } from '../dist/main/ipc/view-updates.js';
import { applyViewUpdate } from '../dist/shared/contracts/view-update.js';
import { conversationEntries } from '../dist/renderer/chat/conversation.js';
import { redactStreamingText } from '../dist/main/security/redact.js';

const assistant=(text,time=2,stopReason='pending')=>({role:'assistant',content:[{type:'thinking',thinking:'PRIVATE REASONING'},{type:'text',text},{type:'toolCall',id:'tool',name:'hidden',arguments:{private:'SECRET ARGS'}}],timestamp:time,stopReason});
const event=(message,type='message_update')=>({type,message,assistantMessageEvent:{type:'text_delta',delta:'ignored'}});

test('all bots expose immutable text-only snapshots, without SDK state mutation or cross-bot leakage',()=>{
  const responses=new AssistantResponses(),source=assistant('Hello');
  responses.update('chief',event(source,'message_start'));const first=responses.draft('chief');
  source.content[1].text+=' world';const second=responses.update('chief',event(source));
  assert.equal(first.text,'Hello');assert.equal(second.text,'Hello world');assert.equal(first.id,second.id);
  assert.equal(second.state,'streaming');assert.equal(source.stopReason,'pending');
  assert.equal(responses.update('chief',event(source)),undefined);
  assert.ok(!JSON.stringify(second).includes('PRIVATE'));assert.ok(!JSON.stringify(second).includes('SECRET ARGS'));
  assert.equal(responses.draft('worker'),null);
  responses.update('worker',event(assistant('Peer response',3)), 'exchange');
  assert.equal(responses.draft('worker').collaborationId,'exchange');assert.equal(responses.draft('chief').text,'Hello world');
  responses.update('chief',event(assistant('Hello world!',2,'stop'),'message_end'));assert.equal(responses.draft('chief').responseState,'done');
  responses.clear('chief');assert.equal(responses.draft('chief'),null);assert.equal(responses.draft('worker').text,'Peer response');
});

test('reasoning-only phases create no bubble; retries and tool rounds have new identities',()=>{
  const responses=new AssistantResponses();assert.equal(responses.update('bot',event(assistant(''))),undefined);
  const first=responses.update('bot',event(assistant('Before tool',2)));
  responses.update('bot',event(assistant('Before tool',2,'toolUse'),'message_end'));responses.clear('bot');
  const next=responses.update('bot',event(assistant('After tool',4)));assert.notEqual(first.id,next.id);
  const failed=responses.update('bot',event({...assistant('DO NOT DISPLAY ERROR',5,'error'),errorMessage:'PRIVATE SDK ERROR'},'message_end'));
  assert.equal(failed.text,'After tool');assert.equal(failed.id,next.id);assert.equal(failed.time,4);assert.equal(failed.state,'failed');
  responses.update('bot',event(assistant('',6),'message_start'));assert.equal(responses.draft('bot'),null);
  const retry=responses.update('bot',event(assistant('Recovered',6)));assert.notEqual(retry.id,next.id);
});

test('reasoning and tool deltas skip answer copying/redaction while retaining the last text snapshot',()=>{
  const responses=new AssistantResponses(),source=assistant('Answer text');
  responses.update('bot',event(source));const first=responses.draft('bot'),revision=responses.revision;
  for(const type of ['thinking_delta','toolcall_delta','thinking_end','toolcall_end']){
    assert.equal(responses.update('bot',{...event(source),assistantMessageEvent:{type,delta:'PRIVATE'}}),undefined);
    assert.equal(responses.draft('bot'),first);assert.equal(responses.revision,revision);
  }
  source.content[1].text+=' finishes';
  assert.equal(responses.update('bot',{...event(source),assistantMessageEvent:{type:'text_end',contentIndex:1,content:'Answer text finishes'}}).text,'Answer text finishes');
});

test('interrupted text is explicit display-only persisted history, never SDK error text or model context',()=>{
  const root=mkdtempSync(path.join(os.tmpdir(),'stream-partial-'));
  try{
    const manager=SessionManager.create(root,path.join(root,'sessions'));
    manager.appendMessage({role:'user',content:'Please explain',timestamp:1});
    manager.appendMessage(assistant('PRIVATE PROVIDER ERROR',2,'error'));
    manager.appendCustomEntry(PARTIAL_RESPONSE,{text:'What I found so far',time:2,state:'failed'});
    const reopened=SessionManager.open(manager.getSessionFile()),messages=transcriptMessages({sessionManager:reopened},[1]);
    assert.deepEqual(messages.map(({role,text,responseState})=>({role,text,responseState})),[{role:'user',text:'Please explain',responseState:undefined},{role:'assistant',text:'What I found so far',responseState:'failed'}]);
    assert.equal(JSON.stringify(reopened.buildSessionContext()).includes('What I found so far'),false);
    const archived=retainedBranch(reopened.getBranch(),[1]);assert.ok(archived.some(entry=>entry.customType===PARTIAL_RESPONSE));assert.ok(!JSON.stringify(archived).includes('PRIVATE PROVIDER ERROR'));assert.ok(archived.some(entry=>entry.type==='message'&&entry.message.role==='user'));
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('live bubbles transfer to stable persisted IDs without merging equal-time replies; DocFoo keys stay unchanged',async()=>{
  const {takeTranscriptRecord}=await import('../dist/renderer/chat/transcript-records.js');
  const draft={id:'response:bot:2:1',role:'assistant',text:'Draft',time:2,responseState:'streaming'};
  const final={id:'saved-entry',role:'assistant',text:'Final',time:2};
  const draftKey=conversationEntries('bot',[draft]).at(-1).key,finalKey=conversationEntries('bot',[final]).at(-1).key;
  const bubble={node:{},flow:{},draft:true,time:2},records=new Map([[draftKey,bubble]]);
  assert.equal(takeTranscriptRecord(records,finalKey,final,new Set([finalKey])),bubble);
  assert.equal(records.has(draftKey),false);assert.equal(records.get(finalKey),bubble);
  bubble.draft=false;
  assert.equal(takeTranscriptRecord(records,'another-key',{...final,id:'other-entry'},new Set()),undefined);
  const repeated=conversationEntries('bot',[final,{...final,id:'other-entry'}]).filter(entry=>entry.kind==='assistant');assert.notEqual(repeated[0].key,repeated[1].key);
  const doc={...draft,id:'query:answer'};
  assert.equal(conversationEntries('builtin-docfoo',[doc]).at(-1).key,conversationEntries('builtin-docfoo',[{...final,id:'query:answer',time:3,docfooQueryId:'query'}]).at(-1).key);
});

test('desktop paints catch up to all available text in one frame, regardless of burst size',()=>{
  for(const count of [1,12,10000]){
    const flow=new ResponseFlow(),text='Fast answer 😀 '.repeat(count);
    flow.update('First chunk ',true);flow.update(text,true);
    assert.equal(flow.text,'');assert.equal(flow.pending,true);
    assert.equal(flow.advance(),text);assert.equal(flow.pending,false);
    flow.update(text+'More arrives.',true);assert.equal(flow.advance(),text+'More arrives.');
    assert.ok(!/[\uD800-\uDBFF]$/.test(flow.text));
  }
});

test('completion, corrections and history are immediate, without a catch-up animation',()=>{
  const flow=new ResponseFlow();flow.update('This is the answer [S1]',true);
  assert.equal(flow.pending,true);
  flow.update('This is the answer [book.md:1-2]',false);
  assert.equal(flow.pending,false);assert.equal(flow.text,'This is the answer [book.md:1-2]');
  flow.update('A larger completed answer '.repeat(1000),false);assert.equal(flow.pending,false);
  const history=new ResponseFlow();history.update('Saved reply 😀',false);assert.equal(history.text,'Saved reply 😀');assert.equal(history.pending,false);
});

test('draft IPC carries just the changing answer and clears it without resending unchanged history',()=>{
  const bot={id:'bot'},messages=[{role:'user',text:'Question'}],base={data:{bots:[bot],activeBotId:'bot'},models:[],browser:null,views:[{bot,messages,draft:null,collaborations:[],busy:true,activity:'Writing',activitySince:1,modelKey:null,thinking:null,levels:[],usage:null}]};
  const publisher=new ViewUpdates();publisher.next(base,1);
  const draft={role:'assistant',text:'Live',responseState:'streaming'},live={...base,views:[{...base.views[0],draft}]};
  const update=publisher.next(live,1).update;assert.equal(update.data,undefined);assert.equal(update.views[0].messages,undefined);
  const merged=applyViewUpdate(base,update);assert.deepEqual(merged.views[0].draft,draft);assert.equal(merged.views[0].messages,messages);
  assert.equal(applyViewUpdate(merged,publisher.next(base,1).update).views[0].draft,null);
});

test('stream redaction handles incomplete tokens and exact secrets spanning transport chunks',()=>{
  const secret='fixture-secret-credential-1234';
  for(const length of [4,10,secret.length])assert.ok(!redactStreamingText('Text '+secret.slice(0,length),[secret]).includes(secret.slice(0,length)));
  assert.ok(!redactStreamingText('api_key=abc').includes('abc'));
  assert.ok(!redactStreamingText('Text sk-short').includes('sk-short'));
  assert.equal(redactStreamingText('Ordinary prose 😀'),'Ordinary prose 😀');
});
