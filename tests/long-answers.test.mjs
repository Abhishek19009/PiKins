import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { toMessages, transcriptMessages } from '../dist/main/chat/messages.js';
import { AssistantResponses } from '../dist/main/chat/assistant-responses.js';
import { PARTIAL_RESPONSE } from '../dist/shared/chat/responses.js';
import { archiveMessage, transcriptRecord } from '../dist/shared/chat/transcript.js';
import { ViewUpdates } from '../dist/main/ipc/view-updates.js';
import { applyViewUpdate } from '../dist/shared/contracts/view-update.js';
import { answerPreview, completeAnswer, ANSWER_PREVIEW_CHARACTERS } from '../dist/renderer/chat/long-answer.js';
import { Element, find, withDom } from './fixtures/minimal-dom.mjs';
const text='x'.repeat(49999)+'🙂\n```ts\n'+('const answer = "汉🙂";\n'.repeat(4000))+'```\n[Citation](https://example.invalid)\nEND_SENTINEL';
const assistant=(value,stopReason='stop')=>({role:'assistant',content:[{type:'text',text:value}],timestamp:2,stopReason,api:'openai-completions',provider:'fixture',model:'offline',usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}});
const event=(value,type='message_update',stopReason='pending')=>({type,message:assistant(value,stopReason),assistantMessageEvent:{type:'text_delta',delta:''}});

test('ordinary and stopped projections preserve the complete answer, Unicode, code fences and final citations',()=>{
  for(const reason of ['stop','aborted']){
    const result=toMessages([{role:'user',content:'Question',timestamp:1},assistant(text,reason)]).at(-1);
    assert.equal(result.text,text);assert.equal(result.text.endsWith('END_SENTINEL'),true);
  }
  const partial={role:'custom',customType:PARTIAL_RESPONSE,content:text,timestamp:2,details:{state:'failed',time:2}};
  assert.equal(toMessages([partial]).at(-1).text,text);
});

test('streaming, final corrections and interrupted snapshots retain their entire text',()=>{
  const responses=new AssistantResponses();assert.equal(responses.update('bot',event(text)).text,text);
  assert.equal(responses.update('bot',event('PRIVATE ERROR','message_end','error')).text,text);
  const corrected=text+'\nFINAL CORRECTION';assert.equal(responses.update('bot',event(corrected,'message_end','stop')).text,corrected);
  const stopped=new AssistantResponses();stopped.update('bot',event(text));assert.equal(stopped.update('bot',event('PRIVATE ABORT','message_end','aborted')).text,text);
});

test('reopened SDK sessions and display-only failed answers retain the full reply without mutating context',()=>{
  const root=mkdtempSync(path.join(os.tmpdir(),'pikins-long-answer-'));
  try{
    const manager=SessionManager.create(root,path.join(root,'sessions'));manager.appendMessage({role:'user',content:'Question',timestamp:1});manager.appendMessage(assistant(text));
    const reopened=SessionManager.open(manager.getSessionFile());assert.equal(transcriptMessages({sessionManager:reopened}).at(-1).text,text);
    manager.appendMessage({role:'user',content:'Second',timestamp:3});manager.appendMessage({...assistant('PRIVATE PROVIDER ERROR','error'),timestamp:4});manager.appendCustomEntry(PARTIAL_RESPONSE,{text,time:4,state:'failed'});
    const failed=SessionManager.open(manager.getSessionFile());assert.equal(transcriptMessages({sessionManager:failed}).at(-1).text,text);assert.equal(failed.buildSessionContext().messages.at(-1).content[0].text,'PRIVATE PROVIDER ERROR');
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('display archives and IPC updates do not silently truncate completed or live replies',()=>{
  const message={role:'assistant',id:'answer',text,time:2},record=transcriptRecord({type:'transcript',id:'answer',messages:[archiveMessage(message)]});assert.equal(record.messages[0].text,text);
  const bot={id:'bot'},base={data:{bots:[bot]},models:[],browser:null,views:[{bot,messages:[],draft:null}]},publisher=new ViewUpdates();publisher.next(base,1);
  const draft={...message,responseState:'streaming'},update=publisher.next({...base,views:[{...base.views[0],draft}]},1).update;
  assert.equal(applyViewUpdate(base,update).views[0].draft.text,text);
});

test('only the explicit Markdown preview is bounded, and it never splits an emoji',()=>{
  const preview=answerPreview(text);assert.equal(preview.length,ANSWER_PREVIEW_CHARACTERS-1);assert.ok(!/[\uD800-\uDBFF]$/.test(preview));assert.equal(answerPreview('Short 🙂'),'Short 🙂');assert.equal(text.endsWith('END_SENTINEL'),true);
});

test('long-answer controls expand safe plain text, copy/export the exact full answer and report failures/cancellation',()=>withDom(async()=>{
  const calls=[];window.pikins={action:async(name,payload)=>{calls.push({name,payload});return true;}};
  const preview=new Element('div');preview.textContent=answerPreview(text);const box=completeAnswer(text,preview),buttons=find(box,node=>node.tagName==='BUTTON'),full=find(box,node=>node.tagName==='PRE')[0];
  assert.match(box.textContent,/Long answer preview/);assert.equal(full.textContent,'');assert.equal(full.hidden,true);
  buttons[0].click();assert.equal(full.hidden,false);assert.equal(full.textContent,text);assert.equal(preview.hidden,true);assert.equal(buttons[0].getAttribute('aria-expanded'),'true');
  buttons[0].click();assert.equal(full.hidden,true);assert.equal(preview.hidden,false);
  await buttons[1].click();await buttons[2].click();assert.deepEqual(calls.map(call=>call.name),['chat:copy-answer','chat:export-answer']);assert.ok(calls.every(call=>call.payload.text===text));
  window.pikins.action=async()=>false;await buttons[2].click();assert.equal(find(box,node=>node.tagName==='SMALL')[0].textContent,'');
  window.pikins.action=async()=>{throw new Error('Disk full');};await buttons[2].click();assert.match(find(box,node=>node.tagName==='SMALL')[0].textContent,/Disk full/);assert.equal(buttons[2].disabled,false);
}));
