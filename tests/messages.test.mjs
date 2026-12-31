import {test} from 'node:test';
import assert from 'node:assert/strict';
import {toMessages,transcriptMessages} from '../dist/main/chat/messages.js';
import {SessionManager} from '@earendil-works/pi-coding-agent';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {PEER_REQUEST,PEER_OUTGOING} from '../dist/main/agents/collaboration.js';

test('both saved and new scheduled turns project to a small routine marker, never a user bubble',()=>{
  const privateTask='Write to a private document with grantId=private-grant';
  const actual=[
    {role:'user',content:`[Scheduled routine: IST watch]\n${privateTask}`,timestamp:1},
    {role:'assistant',content:[{type:'text',text:'I finished the update.'}],timestamp:2},
    {role:'user',content:'What is next?',timestamp:3},
  ];
  const projected=toMessages(actual);
  assert.deepEqual(projected.map(({role,text})=>({role,text})),[
    {role:'routine',text:'IST watch'},
    {role:'assistant',text:'I finished the update.'},
    {role:'user',text:'What is next?'},
  ]);
  assert.equal(JSON.stringify(projected).includes(privateTask),false);
});

const user=(text,time)=>({role:'user',content:text,timestamp:time});
const assistant=(text,time,stopReason='stop')=>({role:'assistant',content:[{type:'text',text}],stopReason,timestamp:time,errorMessage:stopReason==='error'?'Provider failed':undefined});
const tool=(text,time,isError=false)=>({role:'toolResult',content:[{type:'text',text}],toolName:'read_page',isError,timestamp:time});
const rows=items=>toMessages(items).map(({role,text})=>[role,text]);

test('failed turns stay hidden while aborted SDK turns retain their query and partial output',()=>{
  const history=[user('Earlier request',1),assistant('Earlier answer',2),
    user('Broken request',3),assistant('Partial response',4),tool('Temporary action',5),assistant('Sensitive provider error',6,'error'),
    user('Stopped request',7),assistant('Partial draft',8),assistant('This operation was aborted',9,'aborted'),
    user('Later request',10),assistant('Later answer',11)];
  assert.deepEqual(rows(history),[['user','Earlier request'],['assistant','Earlier answer'],['user','Stopped request'],['assistant','Partial draft'],['assistant','This operation was aborted'],['user','Later request'],['assistant','Later answer']]);
  assert.deepEqual(history[2].content,'Broken request');
});

test('aborted final draft and completed tool progress survive legacy failure markers and reload',()=>{
  const root=mkdtempSync(path.join(tmpdir(),'pikins-stop-history-'));
  try{
    const manager=SessionManager.create(root,path.join(root,'sessions'));
    const draft={...assistant('The answer so far',4,'aborted'),api:'openai-completions',provider:'openai',model:'fixture',errorMessage:'PRIVATE SDK DIAGNOSTIC',usage:{input:1,output:1,cacheRead:0,cacheWrite:0,totalTokens:2,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}};
    for(const message of [user('Please investigate',1),assistant('I found the first source',2,'toolUse'),tool('Completed lookup',3),draft])manager.appendMessage(message);
    const reopened=SessionManager.open(manager.getSessionFile());
    const messages=transcriptMessages({sessionManager:reopened},[1]);
    assert.deepEqual(messages.map(({role,text})=>[role,text]),[['user','Please investigate'],['assistant','I found the first source'],['tool','Completed lookup'],['assistant','The answer so far']]);
    assert.ok(messages.every(message=>message.id));assert.ok(!JSON.stringify(messages).includes(draft.errorMessage));
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('an abort before any text arrives still preserves the query and completed actions',()=>{
  assert.deepEqual(rows([user('Check this',1),tool('Work completed',2),assistant('',3,'aborted')]),[['user','Check this'],['tool','Work completed']]);
});

test('an intermediate retry error is suppressed without hiding the recovered turn',()=>{
  const history=[user('Look this up',1),assistant('Transient provider error',2,'error'),tool('browser result',3,true),assistant('Here is the result',4)];
  assert.deepEqual(rows(history),[['user','Look this up'],['tool','browser result'],['assistant','Here is the result']]);
  assert.equal(toMessages(history).find(message=>message.role==='tool').failed,true);
});

test('completed intermediate replies remain visible while tools run, without the next streamed draft',()=>{
  const intermediate=assistant('Let me check what xyz.file does.',2,'toolUse');
  const history=[user('Explain this file.',1),intermediate,tool('Read the file',3),assistant('The file handles',4,'pending')];
  assert.deepEqual(rows(history),[['user','Explain this file.'],['assistant','Let me check what xyz.file does.'],['tool','Read the file']]);
  history[3]=assistant('The file handles request routing.',4);
  assert.equal(rows(history).at(-1)[1],'The file handles request routing.');
});

test('tool failures followed by a successful reply are not failed conversation turns',()=>{
  assert.deepEqual(rows([user('Try that action',1),tool('Request denied',2,true),assistant('I could not do it, but here is the next step',3)]),
    [['user','Try that action'],['tool','Request denied'],['assistant','I could not do it, but here is the next step']]);
});

test('explicit run failure markers hide a turn even when SDK throws before an assistant reply',()=>{
  const history=[user('Existing',1),assistant('Done',2),user('No final assistant',3),tool('partial work',4),user('Unrelated request',5),assistant('Done again',6)];
  assert.deepEqual(toMessages(history,[3]).map(({role,text})=>[role,text]),[['user','Existing'],['assistant','Done'],['user','Unrelated request'],['assistant','Done again']]);
  assert.ok(rows(history).some(([role,text])=>role==='user'&&text==='No final assistant'));
});

test('failed scheduled turns leave no routine marker and streaming drafts never appear',()=>{
  assert.deepEqual(rows([user('[Scheduled routine: Morning report]\nPrivate task',1),assistant('Cannot complete',2,'error')]),[]);
  assert.deepEqual(rows([user('In progress',3),assistant('Partial reply',4,'pending')]),[['user','In progress']]);
  assert.deepEqual(rows([assistant('Old orphaned error',1,'error'),user('Next request',2),assistant('Answer',3)]),[['user','Next request'],['assistant','Answer']]);
});

test('peer request content and duplicate model output never become ordinary user/assistant bubbles',()=>{
  const incoming={role:'custom',customType:PEER_REQUEST,content:'Message from @writer:\nPRIVATE REQUEST BODY',display:false,details:{exchangeId:'peer'},timestamp:3};
  const outgoing={role:'custom',customType:PEER_OUTGOING,content:'',display:false,details:{exchangeId:'nested'},timestamp:5};
  const history=[user('Earlier user',1),assistant('Earlier answer',2),incoming,assistant('Working internally',4,'toolUse'),outgoing,tool('Private workspace excerpt',6),assistant('Specific peer reply',7),user('Next user',8),assistant('Next answer',9)];
  const projected=toMessages(history);assert.deepEqual(projected.map(({role})=>role),['user','assistant','collaboration','collaboration','user','assistant']);
  assert.deepEqual(projected.filter(item=>item.role==='collaboration').map(item=>item.collaborationId),['peer','nested']);
  assert.ok(!JSON.stringify(projected).includes('PRIVATE REQUEST BODY'));assert.ok(!JSON.stringify(projected).includes('Private workspace excerpt'));
  history[6]=assistant('Provider failed',7,'error');assert.ok(!JSON.stringify(toMessages(history)).includes('Provider failed'));
});

test('legacy Chief-routing envelopes become attributed exchange markers, never internal-instruction bubbles',()=>{
  const envelope='Help request from Musy: Send a progress update.. Decide whether to answer from known status or delegate to ONE other suitable bot. Do not delegate back to Musy. Reply with the answer for Musy.';
  const legacy={id:'legacy',fromId:'musy',toId:'chief',question:'Send a progress update.',answer:'Update received.',status:'done',createdAt:3};
  const projected=toMessages([user('Earlier',1),assistant('Done',2),user(envelope,3),assistant('Update received.',4)],[],[legacy]);
  assert.equal(projected.at(-1).role,'collaboration');assert.equal(projected.at(-1).collaborationId,'legacy');
  assert.ok(!JSON.stringify(projected).includes('Decide whether'));assert.ok(!JSON.stringify(projected).includes('Reply with the answer'));
});

test('legacy projection does not guess a similar or duplicate handoff, or hide a genuine user request',()=>{
  const actual=user('Help request from a friend: please draft a reply.',1);assert.equal(toMessages([actual])[0].role,'user');
  const envelope=user('Delegated by Chief: Find page 8\nWork only with your existing permissions. Report a concise result to Chief.',2);
  const similar={id:'short',question:'Find page',createdAt:2},exact={id:'exact',question:'Find page 8',createdAt:3};
  assert.equal(toMessages([envelope],[],[similar,exact])[0].collaborationId,'exact');
  assert.equal(toMessages([envelope],[],[exact,{...exact,id:'duplicate'}])[0].collaborationId,undefined);
});

test('automatic compaction preserves stopped progress without exposing generated summaries',()=>{
  const compact={role:'compactionSummary',summary:'Private summary body',tokensBefore:100,timestamp:5};
  const history=[user('Earlier request',1),assistant('Earlier reply',2),user('Stopped request',3),
    assistant('Intermediate output',4,'toolUse'),compact,assistant('Stopped after compaction',6,'aborted'),user('Later request',7),assistant('Later reply',8)];
  assert.deepEqual(rows(history),[['user','Earlier request'],['assistant','Earlier reply'],['user','Stopped request'],['assistant','Intermediate output'],['compaction','Chat is compacted'],['assistant','Stopped after compaction'],['user','Later request'],['assistant','Later reply']]);
  history[5]=assistant('Successful result after compaction',6);
  assert.deepEqual(rows(history).slice(2,6),[['user','Stopped request'],['assistant','Intermediate output'],['compaction','Chat is compacted'],['assistant','Successful result after compaction']]);
  assert.equal(JSON.stringify(toMessages(history)).includes('Private summary body'),false);
});
