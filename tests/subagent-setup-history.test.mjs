import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {SessionManager} from '@earendil-works/pi-coding-agent';
import {SUBAGENT_SETUP} from '../dist/shared/agents/subagent-setup.js';
import {transcriptMessages,transcriptEntryMessages} from '../dist/main/chat/messages.js';
import {conversationEntries} from '../dist/renderer/chat/conversation.js';
import {archiveMessage,transcriptRecord} from '../dist/shared/chat/transcript.js';
import {HistoryIndex} from '../dist/main/chat/history/history-index.js';
import {PEER_REQUEST} from '../dist/shared/chat/history.js';
import {ViewUpdates} from '../dist/main/ipc/view-updates.js';
import {applyViewUpdate} from '../dist/shared/contracts/view-update.js';
const setup={id:'form',botId:'bot',createdAt:1000,status:'pending',phase:'models',mode:'run',defaults:{explore:{modelKey:'fixture/scout',thinking:'high'},work:{modelKey:'fixture/worker',thinking:'off'}}};

test('setup is display-only, reopens as interrupted, and its live/terminal revisions remain one card',()=>{
 const root=mkdtempSync(path.join(os.tmpdir(),'pikins-setup-history-'));
 try{
  const manager=SessionManager.create(root,root);manager.appendMessage({role:'user',content:'Inspect',timestamp:500});manager.appendCustomEntry(SUBAGENT_SETUP,setup);
  const reopened=SessionManager.open(manager.getSessionFile()),messages=transcriptMessages({sessionManager:reopened});
  assert.equal(messages.find(m=>m.subagentSetup).subagentSetup.status,'interrupted');assert.equal(JSON.stringify(reopened.buildSessionContext()).includes('fixture/scout'),false);
  const live=conversationEntries('bot',messages,undefined,[],[],[],[setup]);assert.equal(live.filter(e=>e.kind==='subagent_setup').length,1);assert.equal(live.find(e=>e.subagentSetup).subagentSetup.status,'pending');
  manager.appendCustomEntry(SUBAGENT_SETUP,{...setup,status:'saved',finishedAt:2000});
  const saved=conversationEntries('bot',transcriptMessages({sessionManager:manager}));assert.equal(saved.filter(e=>e.kind==='subagent_setup').length,1);assert.equal(saved.find(e=>e.subagentSetup).subagentSetup.status,'saved');
  assert.deepEqual(conversationEntries('other',[],undefined,[],[],[],[setup]),[]);
 }finally{rmSync(root,{recursive:true,force:true});}
});

test('setup archives are bounded, inert and reject hidden task/credential payloads',()=>{
 const message={role:'subagent_setup',text:'',id:'entry',time:1000,subagentSetup:setup},archived=archiveMessage(message),record={type:'transcript',id:'entry',messages:[archived]};
 assert.equal(transcriptRecord(record).messages[0].subagentSetup.status,'interrupted');assert.equal(archived.readOnly,true);
 assert.throws(()=>transcriptRecord({...record,messages:[{...archived,subagentSetup:setup}]}),/setup/);
 assert.throws(()=>transcriptRecord({...record,messages:[{...archived,subagentSetup:{...archived.subagentSetup,task:'private'}}]}),/setup/);
 assert.throws(()=>transcriptRecord({...record,messages:[{...archived,subagentSetup:{...archived.subagentSetup,defaults:{...setup.defaults,work:{...setup.defaults.work,apiKey:'secret'}}}}]}),/setup/);
});

test('history indexing keeps interrupted setup in failed and teammate turns',()=>{
 const root=mkdtempSync(path.join(os.tmpdir(),'pikins-setup-index-')),file=path.join(root,'chat.jsonl');
 try{for(const peer of [false,true]){
  const entries=[{type:'session',version:3,id:'fixture',timestamp:new Date(0).toISOString(),cwd:root},
   {type:'message',id:'user',parentId:null,timestamp:new Date(500).toISOString(),message:peer?{role:'custom',customType:PEER_REQUEST,content:'Inspect',details:{exchangeId:'peer'},timestamp:500}:{role:'user',content:'Inspect',timestamp:500}},
   {type:'custom',id:'entry',parentId:'user',timestamp:new Date(1000).toISOString(),customType:SUBAGENT_SETUP,data:setup},
   {type:'message',id:'error',parentId:'entry',timestamp:new Date(2000).toISOString(),message:{role:'assistant',content:[],timestamp:2000,stopReason:'error'}}];
  writeFileSync(file,entries.map(e=>JSON.stringify(e)).join('\n')+'\n');const page=new HistoryIndex().read({file,revision:'fixture',direction:'latest'});
  const messages=page.slices.flatMap(slice=>transcriptEntryMessages(slice.entries,[],[],undefined,slice.turn));assert.equal(messages.find(m=>m.subagentSetup)?.subagentSetup.status,'interrupted');
 }}finally{rmSync(root,{recursive:true,force:true});}
});

test('pending setup crosses status-only IPC without replacing history or granting permission',()=>{
 const bot={id:'bot'},messages=[{role:'user',text:'Inspect'}],data={bots:[bot],activeBotId:'bot'},view={data,models:[],views:[{bot,messages,busy:false,subagentSetups:[]}]},publisher=new ViewUpdates();publisher.next(view,1);
 const update=publisher.next({...view,views:[{...view.views[0],busy:true,subagentSetups:[setup]}]},1).update;
 assert.equal(update.views[0].messages,undefined);assert.equal(update.data,undefined);const merged=applyViewUpdate(view,update);assert.equal(merged.views[0].messages,messages);assert.equal(merged.views[0].subagentSetups[0].id,'form');
});
