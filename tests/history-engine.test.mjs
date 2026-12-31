import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const electron=new URL('./fixtures/electron-stub.mjs',import.meta.url).href;
registerHooks({resolve(specifier,context,next){return specifier==='electron'?{url:electron,shortCircuit:true}:next(specifier,context);}});
const {Engine}=await import('../dist/main/agents/engine.js');
const {Store,createBot,closeStores}=await import('./profile-fixture.mjs');
const {SessionManager}=await import('@earendil-works/pi-coding-agent');
const {HISTORY_PAGE_ENTRIES}=await import('../dist/shared/chat/history.js');
const deferred=()=>{let resolve;const promise=new Promise(done=>{resolve=done;});return {promise,resolve};};
function seed(file,prefix,count=400){
  const header={type:'session',version:3,id:prefix,timestamp:new Date(0).toISOString(),cwd:process.cwd()};
  const entries=Array.from({length:count},(_,i)=>({type:'message',id:`${prefix}-${i}`,parentId:i?`${prefix}-${i-1}`:null,timestamp:new Date(i+1).toISOString(),message:i%2?{role:'assistant',content:[{type:'text',text:`${prefix} reply ${i}`}],timestamp:i+1,stopReason:'stop'}:{role:'user',content:`${prefix} query ${i}`,timestamp:i+1}}));
  writeFileSync(file,[header,...entries].map(JSON.stringify).join('\n')+'\n');
}
async function fixture(work){
  const root=mkdtempSync(path.join(os.tmpdir(),'history-engine-')),store=new Store(root),engine=new Engine(store,{},root,path.join(root,'docfoo-home')),bot=store.data.bots[0],file=path.join(root,'a.jsonl');seed(file,'A');
  await store.updateBot(bot.id,bot=>{bot.sessionFile=file;});engine.createHost=()=>{throw new Error('History must not wake Pi.');};
  try{await work({root,store,engine,bot,file});}finally{await engine.shutdownForUpdate();await closeStores(root);rmSync(root,{recursive:true,force:true});}
}
const selected=engine=>{const view=engine.snapshot();return view.views.find(item=>item.bot.id===view.data.activeBotId);};

test('cold selection, older/newer windows and latest never open an SDK session or wake a bot',()=>fixture(async({engine,bot})=>{
  const open=SessionManager.open;SessionManager.open=()=>{throw new Error('UI must not materialize JSONL through SessionManager.');};
  try{await engine.activate(bot.id);let view=selected(engine);assert.ok(view.historyReady);assert.equal(view.piState,'snoozed');assert.ok(view.messages.length<=HISTORY_PAGE_ENTRIES);assert.equal(view.messages.at(-1).text,'A reply 399');
    const first=view.history.firstId;await engine.historyPage(bot.id,'older',view.history.revision);view=selected(engine);assert.notEqual(view.history.firstId,first);assert.ok(view.history.hasNewer);assert.ok(view.messages.length<=HISTORY_PAGE_ENTRIES);
    assert.equal(await engine.historyPage(bot.id,'older','stale-revision'),false);await engine.historyPage(bot.id,'latest');assert.equal(selected(engine).messages.at(-1).text,'A reply 399');
  }finally{SessionManager.open=open;}
}));

test('a late page for another bot cannot replace the selected chat or wake either bot',()=>fixture(async({root,engine,store,bot})=>{
  const other=createBot('Other history','#abc123'),otherFile=path.join(root,'b.jsonl');seed(otherFile,'B');other.sessionFile=otherFile;
  await store.transaction(()=>{store.data.bots.push(other);});await engine.activate(bot.id);const read=engine.historyReader.read.bind(engine.historyReader),gate=deferred(),started=deferred();
  engine.historyReader.read=async request=>{const page=await read(request);if(request.file===bot.sessionFile){started.resolve();await gate.promise;}return page;};
  const pending=engine.historyPage(bot.id,'older',selected(engine).history.revision);await started.promise;await engine.activate(other.id);gate.resolve();assert.equal(await pending,false);
  const view=selected(engine);assert.equal(view.bot.id,other.id);assert.equal(view.messages.at(-1).text,'B reply 399');assert.ok(view.messages.every(message=>!message.text.startsWith('A ')));assert.equal(view.piState,'snoozed');
}));

test('late reads cannot reinsert messages after session replacement/clear invalidation',()=>fixture(async({root,engine,store,bot})=>{
  await engine.activate(bot.id);const read=engine.historyReader.read.bind(engine.historyReader),gate=deferred(),started=deferred();let hold=true;
  engine.historyReader.read=async request=>{const page=await read(request);if(hold){hold=false;started.resolve();await gate.promise;}return page;};
  const pending=engine.historyPage(bot.id,'older',selected(engine).history.revision);await started.promise;const replacement=path.join(root,'replacement.jsonl');seed(replacement,'NEW',4);
  await store.updateBot(bot.id,bot=>{bot.sessionFile=replacement;});engine.invalidateHistory(bot.id);gate.resolve();await pending;await engine.ensureHistory(bot.id);
  assert.equal(selected(engine).messages.at(-1).text,'NEW reply 3');assert.equal(selected(engine).history.hasOlder,false);assert.ok(!JSON.stringify(selected(engine).messages).includes('A reply'));
}));

test('live appends keep the latest window at the tail instead of freezing the initial first cursor',()=>fixture(async({engine,bot,file})=>{
  const manager=SessionManager.open(file),session={sessionManager:manager,messages:[],getAvailableThinkingLevels(){return [];},getSessionStats(){throw new Error('No model fixture');}};
  engine.hosts.set(bot.id,{session,stop(){},runtime:{async dispose(){}},usedAt:Date.now()});await engine.activate(bot.id);
  for(let i=0;i<20;i++)manager.appendMessage({role:'assistant',content:[{type:'text',text:`Appended ${i}`}],timestamp:2000+i,stopReason:'stop'});
  await engine.ensureHistory(bot.id);const view=selected(engine);assert.equal(view.history.hasNewer,false);assert.equal(view.messages.at(-1).text,'Appended 19');assert.ok(view.messages.length<=HISTORY_PAGE_ENTRIES);
}));

test('completed replies remain visible across an asynchronous projection and a newer streaming draft',()=>fixture(async({engine,bot,file})=>{
  const manager=SessionManager.open(file),session={sessionManager:manager,messages:[],getAvailableThinkingLevels(){return [];},getSessionStats(){throw new Error('No model fixture');}};
  engine.hosts.set(bot.id,{session,stop(){},runtime:{async dispose(){}},usedAt:Date.now()});await engine.activate(bot.id);
  const read=engine.historyReader.read.bind(engine.historyReader),gate=deferred();engine.historyReader.read=async request=>{await gate.promise;return read(request);};
  const completed={id:'response:complete',role:'assistant',text:'Completed intermediate',time:2000,responseState:'done'};
  manager.appendMessage({role:'assistant',content:[{type:'text',text:completed.text}],timestamp:2000,stopReason:'toolUse'});engine.pendingReplies.set(bot.id,[completed]);engine.responses.set(bot.id,{id:'response:next',text:'Next draft',time:2001,state:'streaming'});
  const during=selected(engine);assert.equal(during.pendingReplies[0],completed);assert.equal(during.draft.text,'Next draft');assert.ok(!during.messages.some(message=>message.text===completed.text));
  gate.resolve();await engine.ensureHistory(bot.id);const after=selected(engine);assert.equal(after.pendingReplies.length,0);assert.equal(after.messages.at(-1).text,completed.text);assert.equal(after.draft.text,'Next draft');
}));

test('live appends preserve an older window and keep drafts separate until returning to latest',()=>fixture(async({engine,bot,file})=>{
  const manager=SessionManager.open(file),session={sessionManager:manager,messages:[],getAvailableThinkingLevels(){return [];},getSessionStats(){throw new Error('No model fixture');}};
  engine.hosts.set(bot.id,{session,stop(){},runtime:{async dispose(){}},usedAt:Date.now()});await engine.activate(bot.id);await engine.historyPage(bot.id,'older',selected(engine).history.revision);
  const before=selected(engine).messages.map(message=>message.id),oldWindow=selected(engine).history;
  manager.appendMessage({role:'user',content:'New concurrent query',timestamp:1000});manager.appendMessage({role:'assistant',content:[{type:'text',text:'New concurrent reply'}],timestamp:1001,stopReason:'stop'});
  await engine.ensureHistory(bot.id);const view=selected(engine);assert.deepEqual(view.messages.map(message=>message.id),before);assert.equal(view.history.revision,oldWindow.revision);assert.ok(view.history.hasNewer);
  await engine.historyPage(bot.id,'latest');assert.equal(selected(engine).messages.at(-1).text,'New concurrent reply');assert.ok(selected(engine).messages.length<=HISTORY_PAGE_ENTRIES);
}));

test('Latest retries a discarded page when a new send changes the live leaf during its read',()=>fixture(async({engine,bot,file})=>{
  const manager=SessionManager.open(file),session={sessionManager:manager,messages:[],getAvailableThinkingLevels(){return [];},getSessionStats(){throw new Error('No model fixture');}};
  engine.hosts.set(bot.id,{session,stop(){},runtime:{async dispose(){}},usedAt:Date.now()});await engine.activate(bot.id);await engine.historyPage(bot.id,'older',selected(engine).history.revision);
  const read=engine.historyReader.read.bind(engine.historyReader),gate=deferred(),started=deferred();let hold=true;
  engine.historyReader.read=async request=>{const page=await read(request);if(request.direction==='latest'&&hold){hold=false;started.resolve();await gate.promise;}return page;};
  const latest=engine.historyPage(bot.id,'latest');await started.promise;
  manager.appendMessage({role:'user',content:'Send during latest read',timestamp:1000});gate.resolve();
  assert.equal(await latest,true);assert.equal(selected(engine).history.hasNewer,false);assert.equal(selected(engine).messages.at(-1).text,'Send during latest read');
}));
