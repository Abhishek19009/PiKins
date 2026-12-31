import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { mkdtempSync, mkdirSync, existsSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
const electron=new URL('./fixtures/electron-stub.mjs',import.meta.url).href;
registerHooks({resolve(specifier,context,next){return specifier==='electron'?{url:electron,shortCircuit:true}:next(specifier,context);}});
const {Engine}=await import('../dist/main/agents/engine.js');
const {Store,createBot,closeStores}=await import('./profile-fixture.mjs');
const {ModelRuntime,SessionManager}=await import('@earendil-works/pi-coding-agent');
const {collectBackup,prepareBackupContent}=await import('../dist/main/backup/backup-content.js');
const {contextDigest}=await import('../dist/main/chat/compaction/compaction-archive.js');
const {HistoryIndex}=await import('../dist/main/chat/history/history-index.js');
const {transcriptEntryMessages}=await import('../dist/main/chat/messages.js');
const {MEMORY_INPUT}=await import('../dist/main/chat/compaction/compaction-memory.js');
const {configureMemoryLearning}=await import('../dist/shared/chat/memory/memory.js');
const assistant=(text,time)=>({role:'assistant',content:[{type:'text',text}],timestamp:time,stopReason:'stop',api:'openai-completions',provider:'openai',model:'gpt-4o-mini',usage:{input:100,output:10,cacheRead:0,cacheWrite:0,totalTokens:110,cost:{input:.009,output:.001,cacheRead:0,cacheWrite:0,total:.01}}});
const selected=(engine,id)=>engine.snapshot().views.find(v=>v.bot.id===id);
async function fixture(work){
  const root=mkdtempSync(path.join(os.tmpdir(),'compaction-engine-')),store=new Store(root),engine=new Engine(store,{},root,path.join(root,'docfoo-home')),bot=store.data.bots[0],agentDir=path.join(root,'pi');mkdirSync(agentDir,{recursive:true});
  const fetch=globalThis.fetch;globalThis.fetch=async()=>{throw new Error('Archive tests cannot contact a provider.');};const reports=[];engine.onAlert=(_title,message)=>reports.push(message);engine.browser=()=>({getTabs:()=>[],isPrivate:()=>false});
  const runtime=await ModelRuntime.create({authPath:path.join(agentDir,'auth.json'),modelsPath:path.join(agentDir,'models.json')});await runtime.setRuntimeApiKey('openai','offline-only');engine.modelRuntime=runtime;const model=runtime.getModel('openai','gpt-4o-mini');engine.available=[model];await store.updateBot(bot.id,b=>{b.modelKey='openai/gpt-4o-mini';configureMemoryLearning(b,false);});
  const host=await engine.getHost(bot.id),manager=host.session.sessionManager;manager.appendMessage({role:'user',content:'Old visible request',timestamp:1});manager.appendMessage(assistant('Old visible response',2));manager.appendMessage({role:'toolResult',toolName:'web_search',toolCallId:'call',isError:false,timestamp:3,content:[{type:'text',text:'RAW TOOL '.repeat(30000)}]});const kept=manager.appendMessage({role:'user',content:'Kept request',timestamp:4});manager.appendMessage(assistant('Kept response',5));host.session.refreshContext();
  try{await work({root,store,engine,bot,host,kept,reports});}finally{globalThis.fetch=fetch;await engine.shutdownForUpdate();await closeStores(root);rmSync(root,{recursive:true,force:true});}
}
function compactFixture(host,kept){host.session.compact=async()=>{const manager=host.session.sessionManager;manager.appendCompaction('PRIVATE MODEL SUMMARY',kept,1000);host.session.refreshContext();return {summary:'Summary',firstKeptEntryId:kept,tokensBefore:1000};};}

test('Engine compaction replaces the SDK tree, retains continuous cold UI history, rejects archived edits/Clear and keeps price',()=>fixture(async({root,engine,bot,host,kept,reports})=>{
  await engine.activate(bot.id);const file=host.session.sessionFile,old=host.session,before=selected(engine,bot.id).usage;compactFixture(host,kept);await engine.compact(bot.id);assert.deepEqual(reports,[]);assert.notEqual(host.session,old);assert.ok(bot.transcript);assert.equal(existsSync(file),false);assert.ok(!readFileSync(bot.sessionFile,'utf8').includes('RAW TOOL'));await engine.ensureHistory(bot.id);
  const view=selected(engine,bot.id);assert.equal(view.messages.filter(m=>m.role==='user').length,2);assert.ok(view.messages.filter(m=>m.role==='user').every(m=>m.readOnly));assert.equal(view.usage.cost,before.cost);assert.ok(host.session.messages.some(m=>m.role==='compactionSummary'));
  await assert.rejects(engine.queryEditDraft(bot.id,kept),/read-only/);await assert.rejects(engine.undo(bot.id,kept),/read-only/);await assert.rejects(engine.editQuery(bot.id,kept,'No'),/read-only/);await assert.rejects(engine.clear(bot.id),/continuous conversation/);
  const snapshots=await engine.store.queryMemorySummaries(bot.id,{action:'list'});assert.equal(snapshots.summaries.length,1);assert.ok(host.session.getActiveToolNames().includes('memory_summaries'));const memory=await engine.store.queryMemorySummaries(bot.id,{action:'read',id:snapshots.summaries[0].id});assert.equal(memory.markdown,'PRIVATE MODEL SUMMARY');
  const fresh=host.session.sessionManager.appendMessage({role:'user',content:'New editable query',timestamp:10});host.session.sessionManager.appendMessage(assistant('New reply',11));host.session.refreshContext();assert.equal((await engine.queryEditDraft(bot.id,fresh)).text,'New editable query');await engine.undo(bot.id,fresh);assert.ok(host.session.messages.some(m=>m.role==='compactionSummary'));assert.equal(selected(engine,bot.id).messages.filter(m=>m.role==='user').length,2);
  await engine.prepareBotDeletion(bot.id);const open=SessionManager.open;SessionManager.open=()=>{throw new Error('Cold UI cannot open Pi.');};try{await engine.activate(bot.id);assert.equal(selected(engine,bot.id).piState,'snoozed');assert.equal(selected(engine,bot.id).messages.filter(m=>m.role==='user').length,2);}finally{SessionManager.open=open;}
}));

test('successful automatic/overflow compaction defers pruning until retries and the owned run finish',()=>fixture(async({engine,bot,host,kept,reports})=>{
  const old=host.session,file=old.sessionFile;let during;
  old.prompt=async function(text){this.sessionManager.appendCompaction('Overflow summary',kept,1000);this.refreshContext();this._emit({type:'compaction_end',reason:'overflow',result:{summary:'Summary',firstKeptEntryId:kept,tokensBefore:1000},aborted:false,willRetry:true});during=[existsSync(file),bot.transcript,host.session===old];this.sessionManager.appendMessage({role:'user',content:text,timestamp:20});this.sessionManager.appendMessage(assistant('Retry completed',21));this.refreshContext();};
  assert.equal(await engine.run(bot.id,'Continued retry'),'Retry completed');assert.deepEqual(during,[true,undefined,true]);assert.deepEqual(reports,[]);assert.ok(bot.transcript);assert.notEqual(host.session,old);assert.equal(existsSync(file),false);assert.equal(selected(engine,bot.id).messages.at(-1).text,'Retry completed');assert.equal(selected(engine,bot.id).messages.at(-1).readOnly,undefined);
}));

test('existing compactions and cancelled/failed new compactions never authorize pruning',()=>fixture(async({engine,bot,host,kept})=>{
  host.session.sessionManager.appendCompaction('Existing summary',kept,1000);host.session.refreshContext();const file=host.session.sessionFile,original=readFileSync(file,'utf8');host.session.compact=async()=>{throw new Error('Summary cancelled');};await assert.rejects(engine.compact(bot.id),/cancelled/);assert.equal(bot.transcript,undefined);assert.equal(readFileSync(file,'utf8'),original);assert.equal(host.pendingArchive,undefined);await engine.activate(bot.id);assert.ok(selected(engine,bot.id).messages.filter(m=>m.role==='user').every(m=>m.readOnly));
}));

test('archive and active context round-trip through portable backup with readonly history and cumulative usage',()=>fixture(async({root,engine,store,bot,host,kept,reports})=>{
  compactFixture(host,kept);await engine.compact(bot.id);assert.deepEqual(reports,[]);const context=contextDigest(host.session.sessionManager.buildSessionContext()),cost=selected(engine,bot.id).usage.cost;await store.flush();const stage=path.join(root,'backup'),target=path.join(root,'destination');collectBackup(root,stage);prepareBackupContent(stage,target);const data=JSON.parse(readFileSync(path.join(stage,'pikins.json'),'utf8')),saved=data.bots.find(b=>b.id===bot.id);assert.equal(saved.archivedUsage.cost,bot.archivedUsage.cost);assert.equal(saved.transcript.file,path.join(target,'sessions',bot.id,'transcript.jsonl'));assert.ok(!JSON.stringify(data).includes('RAW TOOL'));
  const current=path.join(stage,'sessions',bot.id,'current.jsonl');assert.equal(contextDigest(SessionManager.open(current).buildSessionContext()),context);const archive={...saved.transcript,file:path.join(stage,'sessions',bot.id,'transcript.jsonl')};const page=new HistoryIndex().read({file:current,archive,revision:'restore',direction:'latest'});const display=page.slices.flatMap(s=>s.messages??transcriptEntryMessages(s.entries,[],[],undefined,s.turn));assert.ok(display.some(m=>m.text==='Old visible response'));assert.ok(display.filter(m=>m.role==='user').every(m=>m.readOnly));assert.equal(cost,bot.usage.cost);
}));

test('manual compaction learns memory without approvals and refreshes role/memory independently of summaries',()=>fixture(async({engine,store,bot,host,kept,reports})=>{
  await store.updateBot(bot.id,b=>{configureMemoryLearning(b,true);b.instructions='Speak as a precise researcher';b.memory=['Existing preference stays verbatim.'];});
  host.session.sessionManager.appendCustomEntry(MEMORY_INPUT,{text:'I prefer concise answers.'});host.session.sessionManager.appendMessage({role:'user',content:'I prefer concise answers.',timestamp:30});host.session.refreshContext();
  engine.modelRuntime.completeSimple=async(_model,context)=>{
    const e=JSON.parse(context.messages[0].content).evidence[0];assert.equal(e.text,'I prefer concise answers.');assert.deepEqual(context.tools,[]);
    return {...assistant('',31),content:[{type:'text',text:JSON.stringify({updates:[{text:'Prefers concise answers.',category:'preference',strength:'explicit',replaceIds:[],evidence:[{sourceId:e.id,quote:e.text}],crossTask:true,crucial:true,sensitive:false,rememberRequested:false}]})}]};
  };
  compactFixture(host,kept);await engine.compact(bot.id);await engine.memoryMaintenance.run(bot.id);await engine.retiring.get(bot.id);
  assert.deepEqual(bot.memory,['Existing preference stays verbatim.','Prefers concise answers.']);assert.equal(bot.instructions,'Speak as a precise researcher');assert.equal(store.data.approvals.length,0);assert.deepEqual(reports,[]);
  const fresh=await engine.getHost(bot.id);assert.ok(fresh.session.systemPrompt.includes('Speak as a precise researcher'));assert.ok(fresh.session.systemPrompt.includes('Prefers concise answers.'));assert.equal(bot.memoryLearning.pending.length,0);assert.ok(selected(engine,bot.id).usage.cost>=.01);
}));

test('overflow memory extraction starts only after the retry finishes and preserves evidence after raw cleanup',()=>fixture(async({engine,store,bot,host,kept,reports})=>{
  await store.updateBot(bot.id,b=>configureMemoryLearning(b,true));const old=host.session,file=old.sessionFile;let retryFinished=false,calls=0;
  engine.modelRuntime.completeSimple=async(_model,context)=>{calls++;assert.equal(retryFinished,true);assert.equal(existsSync(file),false);assert.equal(JSON.parse(context.messages[0].content).evidence[0].text,'I prefer concise answers.');return {...assistant('',35),content:[{type:'text',text:'{"updates":[]}'}]};};
  old.prompt=async function(text){this.sessionManager.appendCompaction('Overflow summary',kept,1000);this.refreshContext();this._emit({type:'compaction_end',reason:'overflow',result:{summary:'Summary',firstKeptEntryId:kept,tokensBefore:1000},aborted:false,willRetry:true});assert.equal(calls,0);this.sessionManager.appendMessage({role:'user',content:text,timestamp:30});this.sessionManager.appendMessage(assistant('Retry complete',31));this.refreshContext();retryFinished=true;};
  await engine.run(bot.id,'I prefer concise answers.');await engine.memoryMaintenance.run(bot.id);assert.equal(calls,1);assert.deepEqual(bot.memory,[]);assert.deepEqual(reports,[]);assert.equal(bot.memoryLearning.pending.length,0);
}));

test('memory extraction failure does not block compaction, survives backup, and retries from preserved original evidence',()=>fixture(async({root,engine,store,bot,host,kept,reports})=>{
  await store.updateBot(bot.id,b=>configureMemoryLearning(b,true));host.session.sessionManager.appendCustomEntry(MEMORY_INPUT,{text:'I prefer concise answers.'});host.session.sessionManager.appendMessage({role:'user',content:'I prefer concise answers.',timestamp:30});host.session.refreshContext();const file=host.session.sessionFile;
  engine.modelRuntime.completeSimple=async()=>{throw new Error('memory provider offline');};compactFixture(host,kept);await engine.compact(bot.id);await engine.memoryMaintenance.run(bot.id);
  assert.ok(bot.transcript);assert.equal(existsSync(file),false);assert.equal(bot.memoryLearning.pending.length,1);assert.deepEqual(bot.memory,[]);assert.ok(reports.some(r=>r.includes('evidence is retained')));
  await store.flush();const stage=path.join(root,'memory-backup'),target=path.join(root,'restored');collectBackup(root,stage);prepareBackupContent(stage,target);const saved=JSON.parse(readFileSync(path.join(stage,'pikins.json'),'utf8')).bots.find(b=>b.id===bot.id);assert.equal(saved.memoryLearning.pending[0].evidence[0].text,'I prefer concise answers.');
  engine.modelRuntime.completeSimple=async()=>({...assistant('',40),content:[{type:'text',text:'{"updates":[]}'}]});await store.updateBot(bot.id,b=>{b.memoryLearning.retryAt=0;});await engine.memoryMaintenance.run(bot.id);assert.equal(bot.memoryLearning.pending.length,0);assert.equal(bot.memoryLearning.error,undefined);
}));

test('evidence persistence failure retains raw history until a safe archive retry',()=>fixture(async({engine,store,bot,host,kept,reports})=>{
  await store.updateBot(bot.id,b=>configureMemoryLearning(b,true));host.session.sessionManager.appendCustomEntry(MEMORY_INPUT,{text:'I prefer concise answers.'});host.session.sessionManager.appendMessage({role:'user',content:'I prefer concise answers.',timestamp:30});host.session.refreshContext();const file=host.session.sessionFile,commit=store.writer.commit;
  engine.modelRuntime.completeSimple=async()=>({...assistant('',40),content:[{type:'text',text:'{"updates":[]}'}]});
  store.writer.commit=function(changes,...rest){if(changes.put.some(row=>row.table==='bots'&&row.value.memoryLearning?.pending.length))throw new Error('evidence disk full');return commit.call(this,changes,...rest);};
  try{compactFixture(host,kept);await engine.compact(bot.id);assert.ok(existsSync(file));assert.equal(bot.transcript,undefined);assert.equal(bot.memoryLearning.pending.length,0);assert.ok(reports.some(r=>r.includes('evidence disk full')));}finally{store.writer.commit=commit;}
  engine.sweep();await engine.archiving.get(bot.id);await engine.memoryMaintenance.run(bot.id);assert.ok(bot.transcript);assert.equal(existsSync(file),false);assert.equal(bot.memoryLearning.pending.length,0);
}));

test('background memory changes never retire an active conversation and refresh the following turn',()=>fixture(async({engine,store,bot,host,kept})=>{
  await store.updateBot(bot.id,b=>configureMemoryLearning(b,true));host.session.sessionManager.appendCustomEntry(MEMORY_INPUT,{text:'I prefer concise answers.'});host.session.sessionManager.appendMessage({role:'user',content:'I prefer concise answers.',timestamp:30});host.session.refreshContext();
  let releaseMemory,beganMemory;const startedMemory=new Promise(r=>beganMemory=r);engine.modelRuntime.completeSimple=async(_model,context)=>{const e=JSON.parse(context.messages[0].content).evidence[0];beganMemory();await new Promise(r=>releaseMemory=r);return {...assistant('',40),content:[{type:'text',text:JSON.stringify({updates:[{text:'Prefers concise answers.',category:'preference',strength:'explicit',replaceIds:[],evidence:[{sourceId:e.id,quote:e.text}],crossTask:true,crucial:true,sensitive:false,rememberRequested:false}]})}]};};
  compactFixture(host,kept);await engine.compact(bot.id);await startedMemory;const current=host.session;
  let beganTurn,releaseTurn;const startedTurn=new Promise(r=>beganTurn=r);current.prompt=async function(text){beganTurn();await new Promise(r=>releaseTurn=r);this.sessionManager.appendMessage({role:'user',content:text,timestamp:50});this.sessionManager.appendMessage(assistant('Finished foreground turn',51));this.refreshContext();};
  const foreground=engine.run(bot.id,'Continue the task');await startedTurn;releaseMemory();await engine.memoryMaintenance.run(bot.id);assert.equal(engine.hosts.get(bot.id),host);assert.equal(host.session,current);assert.deepEqual(bot.memory,['Prefers concise answers.']);
  releaseTurn();assert.equal(await foreground,'Finished foreground turn');await engine.retiring.get(bot.id);const fresh=await engine.getHost(bot.id);assert.ok(fresh.session.systemPrompt.includes('Prefers concise answers.'));
}));

test('failed or cancelled compaction never invokes memory extraction',()=>fixture(async({engine,store,bot,host})=>{
  await store.updateBot(bot.id,b=>configureMemoryLearning(b,true));let calls=0;engine.modelRuntime.completeSimple=async()=>{calls++;throw new Error('unexpected memory call');};
  host.session.sessionManager.appendCustomEntry(MEMORY_INPUT,{text:'I prefer concise answers.'});host.session.sessionManager.appendMessage({role:'user',content:'I prefer concise answers.',timestamp:30});host.session.refreshContext();host.session.compact=async()=>{throw new Error('Compaction cancelled');};
  await assert.rejects(engine.compact(bot.id),/cancelled/);assert.equal(calls,0);assert.equal(bot.memoryLearning.pending.length,0);
}));

test('summary persistence failure preserves raw history until archive retry, then exposes exactly one snapshot',()=>fixture(async({engine,store,bot,host,kept,reports})=>{
  const file=host.session.sessionFile,commit=store.writer.commit;
  store.writer.commit=function(changes,...rest){if(changes.summaries?.length)throw new Error('snapshot disk full');return commit.call(this,changes,...rest);};
  try{compactFixture(host,kept);await engine.compact(bot.id);assert.ok(existsSync(file));assert.equal(bot.transcript,undefined);assert.ok(reports.some(report=>report.includes('snapshot disk full')));assert.equal((await store.queryMemorySummaries(bot.id,{action:'list'})).summaries.length,0);}finally{store.writer.commit=commit;}
  engine.sweep();await engine.archiving.get(bot.id);assert.ok(bot.transcript);assert.equal(existsSync(file),false);assert.equal((await store.queryMemorySummaries(bot.id,{action:'list'})).summaries.length,1);
}));

test('startup imports surviving old compactions without waking models, reconstructing text or authorizing pruning',()=>fixture(async({engine,store,bot,host,kept})=>{
  host.session.sessionManager.appendCompaction('Existing first snapshot',kept,1000);host.session.sessionManager.appendMessage({role:'user',content:'More history',timestamp:15});host.session.sessionManager.appendCompaction('Existing second snapshot',kept,1100);host.session.refreshContext();
  await store.updateBot(bot.id,b=>{b.sessionFile=host.session.sessionFile;});await engine.init();
  const listed=await store.queryMemorySummaries(bot.id,{action:'list'});assert.equal(listed.summaries.length,2);assert.equal(bot.transcript,undefined);assert.equal(existsSync(host.session.sessionFile),true);
  await engine.init();assert.equal((await store.queryMemorySummaries(bot.id,{action:'list'})).summaries.length,2);
}));

test('failed archive profile commit leaves the original SDK writer authoritative and a safe retry needs no new summary',()=>fixture(async({engine,store,bot,host,kept,reports})=>{
  const file=host.session.sessionFile,original=readFileSync(file,'utf8'),oldSession=host.session,commit=store.writer.commit;
  store.writer.commit=function(changes,...rest){if(changes.put.some(row=>row.table==='bots'&&row.value.transcript))throw new Error('archive commit disk full');return commit.call(this,changes,...rest);};
  try{compactFixture(host,kept);await engine.compact(bot.id);assert.equal(bot.transcript,undefined);assert.equal(bot.sessionFile,file);assert.equal(host.session,oldSession);assert.ok(readFileSync(file,'utf8').startsWith(original));assert.ok(reports.some(message=>message.includes('disk full')));}
  finally{store.writer.commit=commit;}
  const context=contextDigest(host.session.sessionManager.buildSessionContext());engine.sweep();await engine.archiving.get(bot.id);assert.ok(bot.transcript);assert.equal(existsSync(file),false);assert.equal(contextDigest(host.session.sessionManager.buildSessionContext()),context);
}));
