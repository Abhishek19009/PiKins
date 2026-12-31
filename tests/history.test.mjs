import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, appendFileSync, readFileSync, renameSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { HistoryIndex } from '../dist/main/chat/history/history-index.js';
import { HistoryReader } from '../dist/main/chat/history/history-reader.js';
import { transcriptEntryMessages, transcriptMessages } from '../dist/main/chat/messages.js';
import { HISTORY_PAGE_ENTRIES, HISTORY_PAGE_BYTES } from '../dist/shared/chat/history.js';

const header={type:'session',version:3,id:'history-fixture',timestamp:new Date(0).toISOString(),cwd:process.cwd()};
function entries(count) {
  return Array.from({length:count},(_,i)=>({type:'message',id:`entry-${i}`,parentId:i?`entry-${i-1}`:null,timestamp:new Date(i+1).toISOString(),message:i%2?{role:'assistant',content:[{type:'text',text:`Reply ${i}`}],timestamp:i+1,stopReason:'stop'}:{role:'user',content:`Query ${i}`,timestamp:i+1}}));
}
function fixture(work) {
  const root=mkdtempSync(path.join(os.tmpdir(),'history-index-')),file=path.join(root,'chat.jsonl');
  const save=(values,head=header)=>writeFileSync(file,[head,...values].map(value=>JSON.stringify(value)).join('\n')+'\n');
  try{return work({root,file,save});}finally{rmSync(root,{recursive:true,force:true});}
}
const request=(file,extra={})=>({file,direction:'latest',...extra,revision:'fixture'});
const projected=(page,hidden=[])=>page.slices.flatMap(slice=>transcriptEntryMessages(slice.entries,hidden,[],undefined,slice.turn,slice.legacy));
const count=page=>page.slices.reduce((sum,slice)=>sum+slice.entries.length,0);

test('large JSONL chats read bounded overlapping windows and every old message remains reachable',()=>fixture(({file,save})=>{
  save(entries(1200));const index=new HistoryIndex();let page=index.read(request(file));
  assert.equal(count(page),HISTORY_PAGE_ENTRIES);assert.equal(projected(page).at(-1).text,'Reply 1199');assert.ok(page.window.hasOlder);assert.equal(page.window.hasNewer,false);
  const seen=new Map();let reads=0;
  for(;;){for(const message of projected(page))seen.set(message.id,message);if(!page.window.hasOlder)break;const before=page.window.firstId;page=index.read(request(file,{direction:'older',...page.window}));assert.notEqual(page.window.firstId,before);assert.ok(count(page)<=HISTORY_PAGE_ENTRIES);assert.ok(++reads<100);}
  const oracle=transcriptMessages({sessionManager:SessionManager.open(file)});
  assert.equal(seen.size,oracle.length);for(const message of oracle)assert.deepEqual(seen.get(message.id),message);
  for(let i=0;i<100&&page.window.hasNewer;i++)page=index.read(request(file,{direction:'newer',...page.window}));
  assert.equal(page.window.hasNewer,false);assert.equal(projected(page).at(-1).text,'Reply 1199');
}));

test('the active parent chain, not physical line order, controls edited and compacted history',()=>fixture(({file,save})=>{
  const values=entries(500),oldLeaf=values.at(-1).id;
  values.push({type:'custom',customType:'pikins.undo',id:'undo',parentId:'entry-99',timestamp:new Date(600).toISOString()});
  values.push({type:'message',id:'replacement',parentId:'undo',timestamp:new Date(601).toISOString(),message:{role:'user',content:'Edited request',timestamp:601}});
  values.push({type:'compaction',id:'compact',parentId:'replacement',summary:'PRIVATE SUMMARY',firstKeptEntryId:'entry-98',tokensBefore:10000,timestamp:new Date(602).toISOString()});
  save(values);const index=new HistoryIndex(),page=index.read(request(file));
  const messages=projected(page);assert.equal(messages.at(-2).text,'Edited request');assert.equal(messages.at(-1).role,'compaction');assert.ok(!JSON.stringify(messages).includes('PRIVATE SUMMARY'));assert.ok(!messages.some(message=>message.text==='Reply 499'));
  const abandoned=index.read(request(file,{leafId:oldLeaf}));assert.equal(projected(abandoned).at(-1).text,'Reply 499');
  assert.throws(()=>index.read(request(file,{direction:'older',firstId:'entry-499'})),/cursor/);
}));

test('a page in the middle of a long turn retains whole-turn failure, partial and peer visibility',()=>fixture(({file,save})=>{
  const values=[];let parent=null,time=1;
  const add=value=>{const entry={...value,id:`turn-${values.length}`,parentId:parent,timestamp:new Date(time++).toISOString()};parent=entry.id;values.push(entry);return entry.id;};
  add({type:'message',message:{role:'user',content:'Failed hidden request',timestamp:10}});
  for(let i=0;i<130;i++)add({type:'message',message:{role:'assistant',content:[{type:'text',text:`Do not show ${i}`}],timestamp:20+i,stopReason:i===129?'error':'stop'}});
  add({type:'compaction',summary:'PRIVATE',firstKeptEntryId:'turn-0',tokensBefore:1000});
  add({type:'message',message:{role:'user',content:'Preserve interrupted request',timestamp:300}});
  for(let i=0;i<140;i++)add({type:'message',message:{role:'assistant',content:[{type:'text',text:`Progress ${i}`}],timestamp:400+i,stopReason:i===139?'error':'stop'}});
  add({type:'custom',customType:'pikins.partial-response',data:{text:'Progress 139',time:539,state:'failed'}});
  add({type:'custom_message',customType:'pikins.peer-request',content:'Internal peer envelope',details:{exchangeId:'peer'},display:false});
  add({type:'message',message:{role:'assistant',content:[{type:'text',text:'Private teammate duplicate'}],timestamp:700,stopReason:'stop'}});
  add({type:'message',message:{role:'user',content:'Continue',timestamp:800}});
  for(let i=0;i<130;i++)add({type:'message',message:{role:'assistant',content:[{type:'text',text:`Latest ${i}`}],timestamp:900+i,stopReason:'stop'}});
  save(values);const index=new HistoryIndex(),seen=new Map();let page=index.read(request(file,{hiddenTurnTimes:[10,300]}));
  for(let i=0;i<20;i++){for(const message of projected(page,[10,300]))seen.set(message.id,message);if(!page.window.hasOlder)break;page=index.read(request(file,{direction:'older',hiddenTurnTimes:[10,300],...page.window}));}
  const oracle=transcriptMessages({sessionManager:SessionManager.open(file)},[10,300]);assert.equal(seen.size,oracle.length);for(const message of oracle)assert.deepEqual(seen.get(message.id),message);
  assert.ok(!JSON.stringify([...seen.values()]).includes('Do not show'));assert.ok(!JSON.stringify([...seen.values()]).includes('Private teammate duplicate'));assert.equal([...seen.values()].filter(message=>message.text==='Progress 139').length,1);
}));

test('page boundaries preserve Q&A, attachment galleries and current-turn browser activity without sending hidden tool bodies',()=>fixture(({file,save})=>{
  const image={id:'a'.repeat(64),name:'Image.png',mimeType:'image/png',width:1,height:1,bytes:68};
  const fileRef={id:'11111111-1111-4111-8111-111111111111',name:'output.txt',kind:'text',bytes:4,sha256:'b'.repeat(64)};
  const batch={id:'question',botId:'bot',createdAt:1,status:'answered',questions:[{id:'scope',label:'Scope',prompt:'Choose scope',options:[{value:'a',label:'A'},{value:'b',label:'B'}]}],answers:[{questionId:'scope',values:['a']}]};
  const values=entries(98),add=(id,message)=>values.push({type:'message',id,parentId:values.at(-1).id,timestamp:new Date(message.timestamp).toISOString(),message});
  add('qna',{role:'toolResult',toolName:'qna',toolCallId:'q',content:[{type:'text',text:'Answered'}],details:{qna:batch},isError:false,timestamp:100});
  add('files',{role:'toolResult',toolName:'document_execute',toolCallId:'f',content:[{type:'text',text:'Output ready'}],details:{chatFiles:[fileRef],chatImages:[image]},isError:false,timestamp:101});
  add('hidden',{role:'toolResult',toolName:'read_file',toolCallId:'h',content:[{type:'text',text:'HIDDEN TOOL PAYLOAD'.repeat(1000)}],isError:false,timestamp:102});
  add('navigate',{role:'toolResult',toolName:'navigate',toolCallId:'n',content:[{type:'text',text:'Opened page'}],isError:false,timestamp:103});
  for(let i=0;i<100;i++)add(`reply-${i}`,{role:'assistant',content:[{type:'text',text:`Progress ${i}`}],timestamp:200+i,stopReason:'stop'});
  save(values);const index=new HistoryIndex(),seen=new Map();let page=index.read(request(file));
  for(let i=0;i<10;i++){for(const message of projected(page))seen.set(message.id,message);assert.ok(!JSON.stringify(page).includes('HIDDEN TOOL PAYLOAD'));if(!page.window.hasOlder)break;page=index.read(request(file,{direction:'older',...page.window}));}
  assert.deepEqual(seen.get('qna').qna,batch);assert.deepEqual(seen.get('files:files').files,[fileRef]);assert.deepEqual(seen.get('files:images').images,[image]);assert.equal(seen.get('navigate').toolName,'navigate');assert.equal(seen.has('hidden'),false);
}));

test('append and a partially written final line do not corrupt cursors or mutate the source',()=>fixture(({file,save})=>{
  const values=entries(300);save(values);const index=new HistoryIndex(),before=index.read(request(file)),revision=before.window.revision;
  const next=entries(302).slice(-2),line=JSON.stringify(next[0]);appendFileSync(file,line.slice(0,40));
  const partialBytes=readFileSync(file);assert.equal(projected(index.read(request(file))).at(-1).text,'Reply 299');assert.deepEqual(readFileSync(file),partialBytes);
  appendFileSync(file,line.slice(40)+'\n'+JSON.stringify(next[1])+'\n');
  const after=index.read(request(file,{direction:'refresh',...before.window}));assert.equal(after.window.revision,revision);assert.ok(after.window.hasNewer);
  const newest=index.read(request(file));assert.equal(projected(newest).at(-1).text,'Reply 301');assert.equal(index.cachedEntries,302);
}));

test('same-size rewrites, truncation and file replacement rebuild the index',()=>fixture(({root,file,save})=>{
  const index=new HistoryIndex();save(entries(200));const first=index.read(request(file));
  const values=entries(200);values.at(-1).message.content[0].text='Other 199';save(values);
  const rewrite=index.read(request(file));assert.equal(projected(rewrite).at(-1).text,'Other 199');assert.notEqual(rewrite.window.revision,first.window.revision);
  save(entries(10));assert.equal(projected(index.read(request(file))).at(-1).text,'Reply 9');
  const replacement=path.join(root,'replacement.jsonl');writeFileSync(replacement,[{...header,id:'different'},...entries(50)].map(JSON.stringify).join('\n')+'\n');rmSync(file);renameSync(replacement,file);assert.equal(projected(index.read(request(file))).at(-1).text,'Reply 49');
}));

test('UI pages have a byte budget as well as an entry count, without truncating stored replies',()=>fixture(({file,save})=>{
  const values=entries(200);for(const value of values)if(value.message.role==='assistant')value.message.content[0].text='x'.repeat(150000);save(values);
  const page=new HistoryIndex().read(request(file));assert.ok(count(page)<HISTORY_PAGE_ENTRIES);assert.ok(Buffer.byteLength(JSON.stringify(page.slices))<HISTORY_PAGE_BYTES+10000);assert.ok(page.window.hasOlder);assert.equal(projected(page).at(-1).text.length,150000);
  assert.equal(SessionManager.open(file).getLeafEntry().message.content[0].text.length,150000);
}));

test('only lightweight offsets are retained, with an LRU file and entry budget',()=>fixture(({root,file,save})=>{
  const index=new HistoryIndex(2,300);save(entries(100));index.read(request(file));
  for(let i=0;i<5;i++){const other=path.join(root,`chat-${i}.jsonl`);writeFileSync(other,readFileSync(file));index.read(request(other));assert.ok(index.cachedFiles<=2);assert.ok(index.cachedEntries<=300);}
  save(entries(500));index.read(request(file));assert.ok(index.cachedEntries<=300);
}));

test('legacy JSONL is read without an SDK rewrite; v1 query IDs remain non-editable until SDK migration',()=>fixture(({file,save})=>{
  const legacy=entries(8).map(({id,parentId,...value})=>value);save(legacy,{...header,version:1});const before=readFileSync(file),page=new HistoryIndex().read(request(file));
  assert.equal(projected(page).length,8);assert.ok(projected(page).every(message=>!message.id));assert.deepEqual(readFileSync(file),before);
  save([{type:'message',id:'custom',parentId:null,timestamp:new Date(1).toISOString(),message:{role:'hookMessage',customType:'pikins.peer-request',content:'Private',details:{exchangeId:'legacy-peer'},timestamp:1}}],{...header,version:2});
  assert.equal(projected(new HistoryIndex().read(request(file)))[0].collaborationId,'legacy-peer');
}));

test('corrupt headers, future versions and parent cycles fail safely without rewriting JSONL',()=>fixture(({file,save})=>{
  for(const content of ['{"type":"message","id":"bad"}\n',JSON.stringify({...header,version:99})+'\n']){writeFileSync(file,content);assert.throws(()=>new HistoryIndex().read(request(file)),/header|version/);assert.equal(readFileSync(file,'utf8'),content);}
  const values=entries(4);values[0].parentId=values.at(-1).id;save(values);assert.throws(()=>new HistoryIndex().read(request(file)),/cycle/);
}));

test('worker reads are asynchronous and close rejects pending/new reads',async()=>{
  const root=mkdtempSync(path.join(os.tmpdir(),'history-worker-')),file=path.join(root,'chat.jsonl'),reader=new HistoryReader();
  try{writeFileSync(file,[header,...entries(10000)].map(JSON.stringify).join('\n')+'\n');let ticked=false;const pending=reader.read(request(file));await new Promise(resolve=>setImmediate(()=>{ticked=true;resolve();}));assert.ok(ticked);const page=await pending;assert.equal(count(page),HISTORY_PAGE_ENTRIES);
    const another=reader.read(request(file));const rejection=assert.rejects(another,/closed/);await reader.close();await rejection;await assert.rejects(reader.read(request(file)),/closed/);
  }finally{await reader.close();rmSync(root,{recursive:true,force:true});}
});
