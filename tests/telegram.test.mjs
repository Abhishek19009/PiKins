import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TelegramService } from '../dist/main/integrations/telegram/service.js';
import { TelegramStorage, validToken } from '../dist/main/integrations/telegram/storage.js';
import { BotApi, TelegramApiError, messageChunks } from '../dist/main/integrations/telegram/api.js';
import { redactSecrets } from '../dist/main/security/redact.js';
import { Store, createBot, closeStores } from './profile-fixture.mjs';
import { Approvals } from '../dist/main/security/approvals.js';
import { Qna } from '../dist/main/agents/qna.js';
import { Collaboration, PEER_REQUEST } from '../dist/main/agents/collaboration.js';
import { ChatFiles } from '../dist/main/media/chat-files.js';
import { fileAttachment } from '../dist/shared/media/chat-files.js';
import { toMessages } from '../dist/main/chat/messages.js';
import { engineGateway } from '../dist/main/integrations/telegram/engine-gateway.js';
import { telegramRequest } from '../dist/main/integrations/telegram/request.js';
import { DOCFOO_ID } from '../dist/shared/docfoo/docfoo.js';

const token='123456789:'+ 'a'.repeat(35),owner={userId:42,chatId:42,name:'Owner'};
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jMZkAAAAASUVORK5CYII=','base64');
const now=Date.now();
const tick=()=>new Promise(resolve=>setTimeout(resolve,5));
async function until(fn){for(let i=0;i<200;i++){if(fn())return;await tick();}throw new Error('Timed out waiting for fixture');}
function fixture({paired=true,enabled=true,interrupted=false,recipient='chief'}={}){
  let saved={token,botId:99,botUsername:'ChiefTestBot',offset:0,enabled,owner:paired?owner:undefined,interrupted,recipient};
  const storage={available:()=>true,read:()=>structuredClone(saved),save:value=>{saved=structuredClone(value);}};
  const calls=[],uploads=[],downloads=[],figureReads=[],deliveries=[],messages=new Map(),backgrounds=new Map(),cancelled=[];let messageId=100,observer,runCount=0,current,approvals=[],questions=[],decisions=[],answers=[];
  const api={
    async call(method,payload={},signal){
      calls.push({method,payload:structuredClone(payload)});
      if(method==='getMe')return {id:99,is_bot:true,username:'ChiefTestBot',first_name:'Chief'};
      if(method==='getWebhookInfo')return {url:''};
      if(method==='getUpdates') {if(calls.filter(c=>c.method==='getUpdates').length===1)return [];await new Promise(resolve=>{if(signal.aborted)resolve();else signal.addEventListener('abort',resolve,{once:true});});return [];}
      if(method==='sendMessage'){deliveries.push({kind:'text',text:payload.text});const result={...payload,message_id:++messageId,chat:{id:payload.chat_id,type:'private'},date:now/1000};messages.set(result.message_id,result);return result;}
      if(method==='editMessageText'){const result={...messages.get(payload.message_id),...payload};messages.set(payload.message_id,result);return result;}
      if(method==='editMessageReplyMarkup'){const result={...messages.get(payload.message_id),...payload};messages.set(payload.message_id,result);return result;}
      return true;
    },
    async download(file,name){downloads.push({file,name});return Buffer.from(file.file_id==='bad'?'\u0000bad':'file contents');},
    async upload(chatId,name,bytes,signal,options){deliveries.push({kind:options?.kind??'document',name});uploads.push({chatId,name,bytes:Buffer.from(bytes),options});},
  };
  const gateway={
    bots:()=>[{id:'chief',name:'Chief',handle:'chief',kind:'chief'},{id:DOCFOO_ID,name:'DocFoo',handle:'docfoo',kind:'docfoo'},{id:'writer',name:'Writer',handle:'writer',kind:'bot'}],
    begin(text,files,signal,recipient='chief'){runCount++;let resolve,reject;const result=new Promise((a,b)=>{resolve=a;reject=b;});current={rootId:'root-'+runCount,text,files,signal,recipient,resolve,reject};signal.addEventListener('abort',()=>reject(new Error('stopped')),{once:true});return {rootId:current.rootId,result};},
    pending(root){return {approvals:approvals.filter(a=>a.rootId===root),questions:questions.filter(q=>q.rootId===root)};},
    approve(root,id,allow){const index=approvals.findIndex(a=>a.rootId===root&&a.id===id);if(index<0)return false;approvals.splice(index,1);decisions.push({root,id,allow});return true;},
    answer(root,bot,id,value){const index=questions.findIndex(q=>q.rootId===root&&q.id===id&&q.botId===bot);if(index<0)return false;questions.splice(index,1);answers.push(value);return true;},
    cancelQuestion(root,bot,id){questions=questions.filter(q=>!(q.rootId===root&&q.id===id&&q.botId===bot));return true;},
    observe(fn){observer=fn;return()=>{observer=undefined;};},
    background:root=>(backgrounds.get(root)??[]).some(task=>task.status==='pending'||task.status==='running'||task.reportStatus==='pending'||task.reportStatus==='delivering'),
    tasks:root=>backgrounds.get(root)??[],
    cancelTask(root,id){const task=(backgrounds.get(root)??[]).find(task=>task.id===id&&(task.status==='pending'||task.status==='running'));if(!task)return false;task.status='cancelled';task.reportStatus='pending';cancelled.push({root,id});return true;},
    readFile(bot,id){return {name:id+'.txt',bytes:Buffer.from('generated by '+bot)};},
    readImage(bot,id){return {name:id+'.png',bytes:Buffer.from('image from '+bot)};},
    readDocfooFigure(queryId,rel){figureReads.push({queryId,path:rel});return {name:path.posix.basename(rel),bytes:png};},
    botName:id=>id==='chief'?'Chief':'Writer',
  };
  const service=new TelegramService(storage,gateway,()=>api,()=>now,0);
  let updateId=0;
  const message=(text,extra={})=>({update_id:updateId++,message:{message_id:++messageId,date:now/1000,chat:{id:42,type:'private'},from:{id:42,first_name:'Owner'},text,...extra}});
  const press=async(message,label,user=42)=>{
    const button=message.reply_markup.inline_keyboard.flat().find(b=>b.text===label);assert.ok(button,'button '+label);
    await service.handleUpdate({update_id:updateId++,callback_query:{id:'callback-'+updateId,from:{id:user,first_name:'Owner'},message:{message_id:message.message_id,date:now/1000,chat:{id:42,type:'private'}},data:button.callback_data}});
  };
  return {storage,service,api,gateway,calls,uploads,downloads,figureReads,deliveries,messages,message,press,cancelled,setBackground:(root,tasks)=>backgrounds.set(root,tasks),get saved(){return saved;},get run(){return current;},get runCount(){return runCount;},get decisions(){return decisions;},get answers(){return answers;},setApprovals:v=>{approvals=v;},setQuestions:v=>{questions=v;},emit:event=>observer?.(event),async select(recipient){await service.setRecipient(recipient);},async ready(){service.start();await until(()=>service.state().connected);},async start(text='Hello'){await service.handleUpdate(message(text));await until(()=>current);},async finish(){current?.resolve('Done');await until(()=>!service.busy);},async close(){current?.resolve('Done');await service.dispose();}};
}
const approval=(id,rootId='root-1')=>({id,rootId,botId:'writer',tool:'write_file',description:'Write report',args:'report.md',status:'pending',createdAt:now,expiresAt:now+60000});
const batch=(questions)=>({id:'batch',botId:'writer',rootId:'root-1',status:'pending',createdAt:now,questions});
const question=(id,extra={})=>({id,label:id,prompt:'Choose '+id,options:[{value:'a',label:'Option A'},{value:'b',label:'Option B'}],...extra});

test('Telegram is optional: disabled connection performs no network calls and exposes no token',async()=>{
  const f=fixture({enabled:false});try{f.service.start();assert.equal(f.calls.length,0);assert.equal(JSON.stringify(f.service.state()).includes(token),false);await f.service.handleUpdate(f.message('hi'));assert.equal(f.runCount,0);}finally{await f.close();}
});
test('QR pairing requires an expiring single-use code and explicit desktop confirmation',async()=>{
  const f=fixture({paired:false});try{
    const state=f.service.newPairing(),code=new URL(state.pairing.url).searchParams.get('start');assert.ok(code);assert.ok(!state.pairing.url.includes(token));
    await f.service.handleUpdate(f.message('/start wrong'));assert.equal(f.service.state().pairing.candidate,undefined);
    await f.service.handleUpdate(f.message('/start '+code,{from:{id:7,first_name:'Visitor'},chat:{id:7,type:'group'}}));assert.equal(f.service.state().pairing.candidate,undefined);
    await f.service.handleUpdate(f.message('/start '+code));assert.equal(f.service.state().pairing.candidate.userId,42);assert.equal(f.saved.owner,undefined);
    await f.service.handleUpdate(f.message('/start '+code,{from:{id:7,first_name:'Other'},chat:{id:7,type:'private'}}));assert.equal(f.service.state().pairing.candidate.userId,42);
    await f.service.confirmPairing();assert.equal(f.saved.owner.userId,42);assert.equal(f.service.state().pairing,undefined);
    await f.service.handleUpdate(f.message('hello',{from:{id:7,first_name:'Other'},chat:{id:7,type:'private'}}));assert.equal(f.runCount,0);
  }finally{await f.close();}
});
test('QR expiration and regeneration invalidate the previous link',async()=>{
  const f=fixture({paired:false});try{
    const old=f.service.newPairing().pairing.url,code=new URL(old).searchParams.get('start');f.service.newPairing();await f.service.handleUpdate(f.message('/start '+code));assert.equal(f.service.state().pairing.candidate,undefined);
    f.service.pairing.expiresAt=now-1;await assert.rejects(f.service.confirmPairing(),/expired/);
  }finally{await f.close();}
});
test('only the paired private user is accepted, duplicates and old updates cannot execute twice',async()=>{
  const f=fixture();try{
    await f.service.handleUpdate(f.message('bad',{chat:{id:42,type:'group'}}));
    await f.service.handleUpdate(f.message('bad',{from:{id:9,first_name:'Other'},chat:{id:9,type:'private'}}));
    await f.service.handleUpdate(f.message('old',{date:(now-20*60000)/1000}));assert.equal(f.runCount,0);
    const incoming=f.message('Work');await f.service.handleUpdate(incoming);await until(()=>f.run);await f.service.handleUpdate(incoming);assert.equal(f.runCount,1);assert.equal(f.saved.offset,incoming.update_id+1);assert.equal(f.saved.interrupted,true);await f.finish();assert.equal(f.saved.interrupted,false);
  }finally{await f.close();}
});
test('attachment captions reach Chief with original bytes; task outputs from teammates are sent once',async()=>{
  const f=fixture();try{
    await f.service.handleUpdate(f.message(undefined,{caption:'Have Writer analyze this',document:{file_id:'file',file_name:'report.pdf',file_size:20}}));await until(()=>f.run);
    assert.equal(f.run.text,'Have Writer analyze this');assert.equal(f.run.files[0].name,'report.pdf');assert.equal(f.run.files[0].bytes.toString(),'file contents');
    const event={type:'artifacts',rootId:f.run.rootId,taskId:'child',botId:'writer',files:[{id:'report',name:'report.txt',kind:'text'}]};f.emit(event);f.emit(event);f.emit({...event,rootId:'unrelated',files:[{id:'secret',name:'secret.txt',kind:'text'}]});await f.finish();assert.deepEqual(f.uploads.map(u=>u.name),['report.txt']);
  }finally{await f.close();}
});
test('photos use the largest delivered variant and albums become one task with combined captions',async()=>{
  const f=fixture();try{
    for(let i=0;i<2;i++)await f.service.handleUpdate(f.message(undefined,{caption:i?'':'Describe these',media_group_id:'album',photo:[{file_id:'small'},{file_id:'large'}]}));
    assert.equal(f.runCount,0);await until(()=>f.run);assert.equal(f.runCount,1);assert.equal(f.run.files.length,2);assert.equal(f.run.files[0].name,'Photo.jpg');assert.equal(f.run.text,'Describe these');await f.finish();
  }finally{await f.close();}
});
test('delegated approvals are exact-root, exact-message, owner-only, allow-once decisions',async()=>{
  const f=fixture();try{
    await f.ready();await f.start();f.setApprovals([approval('wanted'),approval('desktop','desktop-root')]);await f.service.syncInteractions();
    const card=[...f.messages.values()].find(m=>m.text?.startsWith('Approval needed'));assert.ok(card);assert.match(card.text,/Writer/);
    assert.deepEqual(card.reply_markup.inline_keyboard.flat().map(b=>b.text),['Allow once','Deny']);
    await f.press(card,'Allow once',9);assert.equal(f.decisions.length,0);
    await f.press({...card,message_id:9999},'Allow once');assert.equal(f.decisions.length,0);
    await f.press(card,'Allow once');assert.deepEqual(f.decisions,[{root:'root-1',id:'wanted',allow:true}]);
    await f.press(card,'Allow once');assert.equal(f.decisions.length,1);await f.finish();
  }finally{await f.close();}
});
test('large approval arguments are attached rather than silently truncated',async()=>{
  const f=fixture();try{await f.ready();await f.start();f.setApprovals([{...approval('long'),args:'x'.repeat(10000)}]);await f.service.syncInteractions();assert.equal(f.uploads[0].bytes.length,10000);const card=[...f.messages.values()].find(m=>m.text?.startsWith('Approval needed'));assert.match(card.text,/Review the attached/);}finally{await f.close();}
});
test('single and multiple clarification choices require final confirmation and reject stale buttons',async()=>{
  const f=fixture();try{
    await f.ready();await f.start();f.setQuestions([batch([question('first',{allowOther:false}),question('second',{multiple:true,allowOther:false})])]);await f.service.syncInteractions();
    let card=[...f.messages.values()].find(m=>m.text?.includes('Choose first'));const stale=structuredClone(card);
    await f.press(card,'1. Option A');card=f.messages.get(card.message_id);assert.match(card.text,/Choose second/);
    await f.press(stale,'2. Option B');assert.equal(f.answers.length,0);card=f.messages.get(card.message_id);
    await f.press(card,'1. Option A');card=f.messages.get(card.message_id);await f.press(card,'2. Option B');card=f.messages.get(card.message_id);await f.press(card,'Done');card=f.messages.get(card.message_id);
    assert.match(card.text,/Confirm your answers/);assert.equal(f.answers.length,0);await f.press(card,'Confirm answers');assert.deepEqual(f.answers[0],[{questionId:'first',values:['a']},{questionId:'second',values:['a','b']}]);await f.finish();
  }finally{await f.close();}
});
test('custom clarification answers must reply to the exact prompt and never become a new task',async()=>{
  const f=fixture();try{
    await f.ready();await f.start();f.setQuestions([batch([question('custom')])]);await f.service.syncInteractions();let card=[...f.messages.values()].find(m=>m.text?.includes('Choose custom'));
    await f.press(card,'Other: type an answer');const prompt=[...f.messages.values()].find(m=>m.reply_markup?.force_reply);
    await f.service.handleUpdate(f.message('My choice',{reply_to_message:{message_id:prompt.message_id}}));card=f.messages.get(card.message_id);assert.match(card.text,/My choice/);await f.press(card,'Confirm answers');assert.deepEqual(f.answers[0],[{questionId:'custom',values:[],custom:'My choice'}]);assert.equal(f.runCount,1);await f.finish();
  }finally{await f.close();}
});
test('Stop aborts only the originating execution tree; another request does not enter while busy',async()=>{
  const f=fixture();try{await f.start();await f.service.handleUpdate(f.message('second'));assert.equal(f.runCount,1);await f.service.handleUpdate(f.message('/stop'));await until(()=>!f.service.busy);assert.equal(f.run.signal.aborted,true);assert.equal(f.saved.interrupted,false);assert.ok(f.calls.some(c=>c.payload.text?.includes('Completed actions are not undone')));}finally{await f.close();}
});
test('restart emits an interruption notice, never replays the old task, and disconnect deletes credentials',async()=>{
  const f=fixture({interrupted:true});try{await f.ready();await until(()=>!f.saved.interrupted);assert.equal(f.runCount,0);assert.ok(f.calls.some(c=>c.payload.text?.includes('not replayed')));await f.service.disconnect();assert.equal(f.saved,undefined);assert.equal(f.service.state().configured,false);}finally{await f.close();}
});
test('backup suspension blocks ingress and resumes without losing owner authorization',async()=>{
  const f=fixture();try{await f.ready();const resume=f.service.suspend();await f.service.handleUpdate(f.message('while suspended'));assert.equal(f.runCount,0);resume();await tick();await f.service.handleUpdate(f.message('after'));await until(()=>f.run);await assert.rejects(Promise.resolve().then(()=>f.service.suspend()),/Finish or stop/);await f.finish();assert.equal(f.saved.owner.userId,42);}finally{await f.close();}
});
test('connection validation refuses webhooks and another bot token cannot silently retain owner pairing',async()=>{
  const f=fixture();try{
    await assert.rejects(f.service.configure('not a token'),/BotFather/);
    const original=f.api.call;f.api.call=async(method,payload,signal)=>method==='getWebhookInfo'?{url:'https://example.com/hook'}:original(method,payload,signal);
    await assert.rejects(f.service.configure(token),/webhook/);assert.equal(f.saved.owner.userId,42);
    f.api.call=async(method,payload,signal)=>method==='getMe'?{id:100,is_bot:true,username:'NewBot',first_name:'New'}:original(method,payload,signal);
    await f.service.configure(token);assert.equal(f.saved.owner,undefined);assert.ok(f.service.state().pairing.url);
  }finally{await f.close();}
});
test('secure connection storage is machine-local, encrypted, and has no plaintext fallback',()=>{
  const root=mkdtempSync(path.join(os.tmpdir(),'telegram-secret-'));let available=true;
  const encryption={available:()=>available,encrypt:text=>Buffer.from(text.split('').reverse().join('')),decrypt:bytes=>bytes.toString().split('').reverse().join('')};
  try{const store=new TelegramStorage(root,encryption),value={token,botId:99,botUsername:'ChiefBot',enabled:true,offset:8,owner};store.save(value);assert.deepEqual(store.read(),value);const file=path.join(root,'telegram','connection.dpapi');assert.equal(readFileSync(file).toString().includes(token),false);assert.equal(existsSync(path.join(root,'pikins.json')),false);available=false;assert.throws(()=>store.read(),/secure storage/);assert.throws(()=>store.save(value),/plaintext/);store.save(undefined);assert.equal(existsSync(file),false);}finally{rmSync(root,{recursive:true,force:true});}
});
test('API does not leak bot tokens or upstream error bodies and respects explicit rate limits',async()=>{
  const api=new BotApi(token,async()=>{throw new Error('network '+token);});await assert.rejects(api.call('getMe'),error=>!error.message.includes(token));
  const rate=new BotApi(token,async()=>new Response(JSON.stringify({ok:false,error_code:429,description:token,parameters:{retry_after:3}}),{status:429}));await assert.rejects(rate.call('sendMessage'),error=>error instanceof TelegramApiError&&error.retryAfter===3&&!error.message.includes(token));
  assert.equal(validToken(token),true);assert.equal(redactSecrets('token '+token).includes(token),false);
});
test('Telegram file downloads enforce declared and streamed limits and reject unsafe paths',async()=>{
  let called=0;const api=new BotApi(token,async url=>{called++;if(String(url).includes('/getFile'))return new Response(JSON.stringify({ok:true,result:{file_path:'documents/test.txt'}}));return new Response(Buffer.alloc(1_000_001));});
  await assert.rejects(api.download({file_id:'x',file_size:30_000_000},'x.pdf'),/too large/);assert.equal(called,0);
  await assert.rejects(api.download({file_id:'x'},'x.txt'),/size limit/);
  const unsafe=new BotApi(token,async()=>new Response(JSON.stringify({ok:true,result:{file_path:'../secret'}})));await assert.rejects(unsafe.download({file_id:'x'},'x.txt'),/invalid file reference/);
});
test('message splitting preserves Unicode and every character without invalid surrogate pairs',()=>{
  const text='😀'.repeat(5000)+'<>&_'+ 'a'.repeat(6000),chunks=messageChunks(text);assert.equal(chunks.join(''),text);assert.ok(chunks.every(chunk=>chunk.length<=3800&&!/[\uD800-\uDBFF]$/.test(chunk)));
});
test('task correlation is inherited by delegated approvals and questions without granting permission',async()=>{
  const root=mkdtempSync(path.join(os.tmpdir(),'telegram-root-'));
  try{
    const store=new Store(root),bot=store.data.bots[0],writer=createBot('Writer');store.data.bots.push(writer);await store.save();const approvals=new Approvals(store),qna=new Qna();
    const team=new Collaboration(store,async(task)=>{team.begin(task);const approval=approvals.request(writer.id,'write_file','Write',task.controller.signal);await store.flush();assert.equal(store.data.approvals.at(-1).rootId,parent.root.id);await approvals.respond(store.data.approvals.at(-1).id,false);await approval;const result=qna.request(writer.id,'questions',[question('choice')],task.controller.signal,{rootId:team.current(writer.id).root.id});assert.equal(qna.pendingFor(writer.id)[0].rootId,parent.root.id);qna.cancel(writer.id,'questions');await result;return 'done';},()=>{},()=>{});
    approvals.contextFor=id=>({rootId:team.current(id)?.root.id});const parent=team.task(bot.id);team.begin(parent);await team.request(bot.id,writer.id,'work');assert.deepEqual(approvals.permissionsFor(writer.id),{all:false,tools:[]});team.finish(parent);qna.shutdown();await approvals.shutdown();
  }finally{await closeStores(root);rmSync(root,{recursive:true,force:true});}
});
test('cursor persistence failure blocks dispatch rather than risking duplicated execution',async()=>{
  const f=fixture();try{const original=f.storage.save;f.storage.save=()=>{throw new Error('disk full');};await assert.rejects(f.service.handleUpdate(f.message('must not run')),/disk full/);assert.equal(f.runCount,0);assert.equal(f.saved.offset,0);f.storage.save=original;}finally{await f.close();}
});
test('failed approval delivery stays pending and is retried without granting or running another task',async()=>{
  const f=fixture();try{await f.ready();await f.start();f.setApprovals([approval('retry')]);const original=f.api.call;let failed=false;f.api.call=async(method,payload,signal)=>{if(method==='sendMessage'&&payload.text?.startsWith('Approval needed')&&!failed){failed=true;throw new Error('offline');}return original(method,payload,signal);};await f.service.syncInteractions();assert.equal(f.decisions.length,0);await f.service.syncInteractions();const card=[...f.messages.values()].find(m=>m.text?.startsWith('Approval needed'));assert.ok(card);await f.press(card,'Deny');assert.equal(f.decisions[0].allow,false);assert.equal(f.runCount,1);await f.finish();}finally{await f.close();}
});
test('multi-choice custom answers retain selected options and show both in the confirmation',async()=>{
  const f=fixture();try{await f.ready();await f.start();f.setQuestions([batch([question('combo',{multiple:true})])]);await f.service.syncInteractions();let card=[...f.messages.values()].find(m=>m.text?.includes('Choose combo'));await f.press(card,'1. Option A');card=f.messages.get(card.message_id);await f.press(card,'Other: type an answer');const prompt=[...f.messages.values()].find(m=>m.reply_markup?.force_reply);await f.service.handleUpdate(f.message('Custom option',{reply_to_message:{message_id:prompt.message_id}}));card=f.messages.get(card.message_id);assert.match(card.text,/Option A, Custom option/);await f.press(card,'Confirm answers');assert.deepEqual(f.answers[0],[{questionId:'combo',values:['a'],custom:'Custom option'}]);await f.finish();}finally{await f.close();}
});
test('Stop during attachment download cancels it before any model task starts',async()=>{
  const f=fixture();let downloading=false;try{f.api.download=async(file,name,signal)=>{downloading=true;await new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(new Error('download aborted')),{once:true}));return Buffer.from('never');};await f.service.handleUpdate(f.message(undefined,{document:{file_id:'fixture',file_name:'file.txt'}}));await until(()=>downloading);await f.service.handleUpdate(f.message('/stop'));await until(()=>!f.service.busy);assert.equal(f.runCount,0);}finally{await f.close();}
});
test('disconnect aborts hanging outbound delivery instead of waiting for network timeouts',async()=>{
  const f=fixture();let sending=false;try{const original=f.api.call;f.api.call=async(method,payload,signal)=>{if(method==='sendMessage'){sending=true;await new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(new Error('aborted')),{once:true}));}return original(method,payload,signal);};await f.start();f.run.resolve('Actual reply');await until(()=>sending);const started=Date.now();await f.service.disconnect();assert.ok(Date.now()-started<500);assert.equal(f.runCount,1);assert.equal(f.saved,undefined);}finally{await f.close();}
});
test('known upload rate-limit refusals retry safely without executing the agent again',async()=>{
  const f=fixture();try{await f.start();const original=f.api.upload;let attempts=0;f.api.upload=async(...args)=>{attempts++;if(attempts===1)throw new TelegramApiError(429,0.001);return original(...args);};f.emit({type:'artifacts',rootId:f.run.rootId,taskId:'child',botId:'writer',files:[{id:'report',name:'report.txt',kind:'text'}]});await f.finish();assert.equal(attempts,2);assert.equal(f.uploads.length,1);assert.equal(f.runCount,1);}finally{await f.close();}
});
test('an expired approval is never reported as allowed by the Engine gateway',async()=>{
  const root=mkdtempSync(path.join(os.tmpdir(),'telegram-expired-'));try{const store=new Store(root),approvals=new Approvals(store),bot=store.data.bots[0];approvals.contextFor=()=>({rootId:'root'});const pending=approvals.request(bot.id,'write_file','Write');await store.flush();const item=store.data.approvals.at(-1);item.expiresAt=Date.now()-1;const gateway=engineGateway({approvals,observeTasks:()=>()=>{}},store);assert.equal(await gateway.approve('root',item.id,true),false);assert.equal(await pending,false);assert.equal(item.status,'expired');await approvals.shutdown();}finally{await closeStores(root);rmSync(root,{recursive:true,force:true});}
});
test('successful Telegram turns show native typing and only the actual reply, not progress/completed bubbles',async()=>{
  const f=fixture();try{await f.start();assert.ok(f.calls.some(c=>c.method==='sendChatAction'&&c.payload.action==='typing'));assert.equal(f.calls.filter(c=>c.method==='sendMessage').length,0);await f.finish();assert.deepEqual(f.calls.filter(c=>c.method==='sendMessage').map(c=>c.payload.text),['Done']);assert.equal(f.calls.filter(c=>c.method==='editMessageText').length,0);const count=f.calls.filter(c=>c.method==='sendChatAction').length;await tick();assert.equal(f.calls.filter(c=>c.method==='sendChatAction').length,count);}finally{await f.close();}
});
test('uploading generated files uses native upload status and explicit /status remains available',async()=>{
  const f=fixture();try{await f.start();await f.service.handleUpdate(f.message('/status'));assert.ok(f.calls.some(c=>c.method==='sendMessage'&&c.payload.text==='Chief is working…'));f.emit({type:'artifacts',rootId:f.run.rootId,taskId:'child',botId:'writer',files:[{id:'report',name:'report.txt',kind:'text'}]});await f.finish();assert.ok(f.calls.some(c=>c.method==='sendChatAction'&&c.payload.action==='upload_document'));assert.equal(f.uploads.length,1);assert.equal(f.calls.some(c=>c.payload.text==='Completed.'),false);}finally{await f.close();}
});
test('native action failures cannot block responses, tool approvals, or cause status-text fallbacks',async()=>{
  const f=fixture();try{const original=f.api.call;f.api.call=async(method,payload,signal)=>{if(method==='sendChatAction')throw new Error('typing unsupported');return original(method,payload,signal);};await f.ready();await f.start();f.setApprovals([approval('wanted')]);await f.service.syncInteractions();const card=[...f.messages.values()].find(m=>m.text?.startsWith('Approval needed'));assert.ok(card);await f.press(card,'Allow once');await f.finish();assert.equal(f.decisions[0].allow,true);assert.ok(f.calls.some(c=>c.payload.text==='Done'));assert.equal(f.calls.some(c=>c.payload.text?.startsWith('Received.')),false);}finally{await f.close();}
});
test('pending approvals and clarification questions pause the typing indicator until the owner responds',async()=>{
  const f=fixture();try{await f.ready();await f.start();const count=f.calls.filter(c=>c.method==='sendChatAction').length;f.setQuestions([batch([question('wait')])]);await f.service.syncInteractions();await f.service.active.presence.refresh();assert.equal(f.calls.filter(c=>c.method==='sendChatAction').length,count);let card=[...f.messages.values()].find(m=>m.text?.includes('Choose wait'));await f.press(card,'1. Option A');card=f.messages.get(card.message_id);await f.press(card,'Confirm answers');await f.service.active.presence.refresh();assert.equal(f.calls.filter(c=>c.method==='sendChatAction').length,count+1);await f.finish();}finally{await f.close();}
});
test('explicit attachment handoff keeps references bot-owned and projects originals without fake messages',async()=>{
  const root=mkdtempSync(path.join(os.tmpdir(),'telegram-transfer-'));
  try{
    const store=new Store(root),chief=store.data.bots[0],writer=createBot('Writer');store.data.bots.push(writer);await store.save();const files=new ChatFiles(root),original=files.put(chief.id,'source.txt',Buffer.from('only selected file'),true);let copied;
    const team=new Collaboration(store,async(task,text)=>{assert.equal(task.botId,writer.id);assert.ok(text.includes(copied.id));return 'done';},()=>{},()=>{},async(sender,target,ids)=>{assert.deepEqual(ids,[original.id]);const ref=files.get(sender,ids[0],[original]);copied=files.put(target,ref.name,files.read(sender,ref),true);return {text:fileAttachment(copied),images:[]};});
    const parent=team.task(chief.id);team.begin(parent);await team.request(chief.id,writer.id,'read selected',undefined,[original.id]);assert.notEqual(copied.id,original.id);assert.throws(()=>files.read(writer.id,original));
    const projected=toMessages([{role:'custom',customType:PEER_REQUEST,content:'Message from Chief:\n'+fileAttachment(copied),details:{exchangeId:'exchange'},timestamp:now}]);assert.deepEqual(projected.map(m=>m.role),['collaboration','files']);assert.equal(projected[1].files[0].id,copied.id);team.finish(parent);
  }finally{await closeStores(root);rmSync(root,{recursive:true,force:true});}
});

const streamEvent=(rootId,text,{taskId=rootId,botId='chief',exchangeId,id='answer',state='streaming'}={})=>({type:'response',rootId,taskId,botId,exchangeId,response:{id,text,state,time:now}});

test('Chief and direct DocFoo deliver answer text before the request finishes and reconcile the same message',async()=>{
  for(const recipient of ['chief','docfoo']){
    const f=fixture({recipient});try{
      await f.start('Query');
      f.emit(streamEvent('desktop-root','PRIVATE DESKTOP'));f.emit(streamEvent(f.run.rootId,'PRIVATE WORKER',{taskId:'worker',botId:'writer'}));
      f.emit(streamEvent(f.run.rootId,'**Live** reply',{botId:recipient}));await f.service.active.stream.flush();
      const live=[...f.messages.values()].find(message=>message.text==='**Live** reply');assert.ok(live);assert.equal(f.service.busy,true);
      assert.equal(f.calls.some(call=>call.payload.text?.includes('PRIVATE')),false);
      f.emit(streamEvent(f.run.rootId,'**Live** reply grows',{botId:recipient}));await f.service.active.stream.flush();assert.equal(f.messages.get(live.message_id).text,'**Live** reply grows');
      f.run.resolve('**Live** reply finished.');await until(()=>!f.service.busy);
      assert.equal(f.messages.get(live.message_id).text,'Live reply finished.');assert.equal(f.messages.get(live.message_id).entities[0].type,'bold');
      assert.equal(f.calls.filter(call=>call.method==='sendMessage').length,1);assert.equal(f.runCount,1);
    }finally{await f.close();}
  }
});

test('DocFoo figures are delivered only after the streamed text is finalized, using exact query-bound evidence',async()=>{
  const f=fixture();try{
    await f.select('docfoo');await f.start('Show diagram');f.emit(streamEvent(f.run.rootId,'**Main** diagram',{botId:'docfoo'}));await f.service.active.stream.flush();
    assert.equal(f.uploads.length,0);f.run.resolve({text:'**Main** diagram\n\n![Detail](paper/assets/f.png)\n\nExplanation.',docfoo:{queryId:'stream-query',figures:[{path:'paper/assets/f.png'}]}});await until(()=>!f.service.busy);
    assert.equal(f.calls.filter(call=>call.method==='sendMessage').length,1);assert.equal(f.uploads.length,1);assert.deepEqual(f.figureReads,[{queryId:'stream-query',path:'paper/assets/f.png'}]);
    assert.ok([...f.messages.values()][0].text.includes('[Figure 1]'));assert.ok([...f.messages.values()][0].text.includes('Explanation.'));
  }finally{await f.close();}
});

test('Stop retains the visible Telegram draft as incomplete and ignores late answer events',async()=>{
  const f=fixture();try{
    await f.start();f.emit(streamEvent(f.run.rootId,'The answer so far'));await f.service.active.stream.flush();const draft=[...f.messages.values()].find(message=>message.text==='The answer so far');
    await f.service.handleUpdate(f.message('/stop'));await until(()=>!f.service.busy);f.emit(streamEvent(f.run.rootId,'LATE'));
    assert.match(f.messages.get(draft.message_id).text,/Stopped: incomplete answer/);assert.equal(f.calls.some(call=>call.payload.text==='LATE'),false);assert.equal(f.runCount,1);
  }finally{await f.close();}
});

const detached=(id='task-1')=>({id,rootId:'root-1',fromId:'chief',toId:'writer',detached:true,status:'running',createdAt:now,question:'Work',answer:'',to:{id:'writer',name:'Writer',color:'#abc'}});
test('Telegram retains approvals/questions and automatic results after Chief acknowledges, while accepting a new request',async()=>{
  const f=fixture();try{
    await f.ready();await f.start();f.setBackground('root-1',[detached()]);f.run.resolve('Dispatched to Writer.');await until(()=>!f.service.active);
    assert.equal(f.service.busy,true);assert.equal(f.saved.interrupted,true);
    await f.service.handleUpdate(f.message('A new independent request'));await until(()=>f.runCount===2);assert.equal(f.run.rootId,'root-2');
    f.setApprovals([approval('after-ack')]);f.setQuestions([batch([question('late',{allowOther:false})])]);await f.service.syncInteractions();
    let card=[...f.messages.values()].find(m=>m.text?.startsWith('Approval needed'));assert.ok(card);await f.press(card,'Allow once');assert.equal(f.decisions[0].root,'root-1');
    card=[...f.messages.values()].find(m=>m.text?.includes('Choose late'));await f.press(card,'1. Option A');card=f.messages.get(card.message_id);await f.press(card,'Confirm answers');assert.equal(f.answers.length,1);
    f.run.resolve('New request answered.');await until(()=>!f.service.active);
    f.emit({type:'artifacts',rootId:'root-1',taskId:'worker',botId:'writer',files:[{id:'late-report',name:'report.txt',kind:'text'}]});
    f.emit({type:'reply',rootId:'desktop-root',taskId:'unrelated',botId:'chief',text:'Private unrelated result'});
    f.setBackground('root-1',[]);f.emit({type:'reply',rootId:'root-1',taskId:'report',botId:'chief',text:'Writer finished the original task.'});await until(()=>!f.service.busy);
    const texts=f.calls.filter(c=>c.method==='sendMessage').map(c=>c.payload.text);assert.ok(texts.includes('Writer finished the original task.'));assert.equal(texts.includes('Private unrelated result'),false);
    assert.deepEqual(f.uploads.map(file=>file.name),['late-report.txt']);assert.equal(f.saved.interrupted,false);assert.equal(f.runCount,2);
  }finally{await f.close();}
});
test('Chief detached follow-ups stream in their originating root, not in a newer foreground request',async()=>{
  const f=fixture();try{
    await f.start();f.setBackground('root-1',[detached()]);f.run.resolve('Dispatched.');await until(()=>!f.service.active);
    f.emit(streamEvent('root-1','Follow-up so far',{taskId:'report',exchangeId:'task-1'}));await f.service.roots.get('root-1').reports.get('task-1').flush();
    const live=[...f.messages.values()].find(message=>message.text==='Follow-up so far');assert.ok(live);
    await f.service.handleUpdate(f.message('New request'));await until(()=>f.runCount===2);
    f.emit(streamEvent('root-1','Follow-up grows',{taskId:'report',exchangeId:'task-1'}));
    f.setBackground('root-1',[]);f.emit({type:'reply',rootId:'root-1',taskId:'task-1',botId:'chief',exchangeId:'task-1',text:'**Follow-up** finished.'});
    await until(()=>f.messages.get(live.message_id).text==='Follow-up finished.');assert.equal(f.service.active.rootId,'root-2');
    await f.finish();assert.equal(f.calls.filter(call=>call.method==='sendMessage'&&call.payload.text?.startsWith('Follow-up')).length,1);
  }finally{await f.close();}
});

test('a very fast detached result is delivered after the initial acknowledgement, never before it',async()=>{
  const f=fixture();try{
    await f.start();f.setBackground('root-1',[detached()]);f.emit({type:'reply',rootId:'root-1',taskId:'report',botId:'chief',text:'Original task finished.'});
    assert.equal(f.calls.filter(c=>c.method==='sendMessage').length,0);f.setBackground('root-1',[]);f.run.resolve('Dispatched.');await until(()=>!f.service.busy);
    assert.deepEqual(f.calls.filter(c=>c.method==='sendMessage').map(c=>c.payload.text),['Dispatched.','Original task finished.']);
  }finally{await f.close();}
});
test('Telegram Stop only aborts the foreground response; explicit task cancellation is origin-scoped',async()=>{
  const f=fixture();try{
    await f.start();const task=detached();f.setBackground('root-1',[task]);await f.service.handleUpdate(f.message('/stop'));await until(()=>!f.service.active);
    assert.equal(task.status,'running');assert.equal(f.run.signal.aborted,true);assert.equal(f.cancelled.length,0);
    await f.service.handleUpdate(f.message('/stop desktop-task'));assert.equal(f.cancelled.length,0);
    await f.service.handleUpdate(f.message('/status'));assert.ok(f.calls.some(c=>c.payload.text?.includes('task-1')));
    await f.service.handleUpdate(f.message('/stop task-1'));assert.deepEqual(f.cancelled,[{root:'root-1',id:'task-1'}]);
    f.setBackground('root-1',[]);f.emit({type:'reply',rootId:'root-1',taskId:'report',botId:'chief',text:'Writer task stopped.'});await until(()=>!f.service.busy);
  }finally{await f.close();}
});
test('ambiguous follow-up delivery failure does not resend or rerun the model',async()=>{
  const f=fixture();try{
    await f.ready();await f.start();f.setBackground('root-1',[detached()]);f.run.resolve('Dispatched.');await until(()=>!f.service.active);
    const original=f.api.call;let attempts=0;f.api.call=async(method,payload,signal)=>{if(method==='sendMessage'&&payload.text==='Late summary'){attempts++;throw new Error('Ambiguous connection failure');}return original(method,payload,signal);};
    f.setBackground('root-1',[]);f.emit({type:'reply',rootId:'root-1',taskId:'report',botId:'chief',text:'Late summary'});await until(()=>!f.service.busy);await f.service.syncInteractions();
    assert.equal(attempts,1);assert.equal(f.runCount,1);assert.match(f.service.state().status,/follow-up/);
  }finally{await f.close();}
});

test('only explicit selection routes requests; the removed dfq trigger stays ordinary verbatim text',()=>{
  for(const text of ['dfq Why attention?','Why DFQ attention?','dfq DFQ','  dfq\nWhy?\n  DFQ  ','Ask @docfoo for evidence','dfq日本語','  ordinary text  ']){
    assert.deepEqual(telegramRequest(text),{recipient:'chief',text});
    assert.deepEqual(telegramRequest(text,'docfoo'),{recipient:'docfoo',text});
    assert.deepEqual(telegramRequest(text,'writer'),{recipient:'writer',text});
  }
});
test('selected DocFoo delivers only its actual answer, without Chief follow-ups or uploads',async()=>{
  const f=fixture({recipient:'docfoo'});try{
    await f.start('What is DFQ attention?');assert.equal(f.run.recipient,'docfoo');assert.equal(f.run.text,'What is DFQ attention?');assert.deepEqual(f.run.files,[]);
    assert.equal(f.calls.filter(c=>c.method==='sendMessage').length,0);
    f.emit({type:'reply',rootId:f.run.rootId,taskId:'report',botId:'chief',text:'Must not follow up'});
    f.emit({type:'artifacts',rootId:f.run.rootId,taskId:'file',botId:'chief',files:[{id:'source',name:'source.txt',kind:'text'}]});
    const answer='DocFoo answer\n\n**Evidence** [paper/content.md:1-3]';f.run.resolve(answer);await until(()=>!f.service.busy);
    const delivered=f.calls.filter(c=>c.method==='sendMessage').map(c=>c.payload);
    assert.deepEqual(delivered.map(payload=>payload.text),['DocFoo answer\n\nEvidence [paper/content.md:1-3]']);assert.equal(delivered[0].entities[0].type,'bold');assert.equal(f.uploads.length,0);assert.equal(f.runCount,1);assert.equal(f.saved.interrupted,false);
    await f.select('chief');await f.service.handleUpdate(f.message('ordinary request'));await until(()=>f.runCount===2);assert.equal(f.run.recipient,'chief');await f.finish();
  }finally{await f.close();}
});
test('selected DocFoo captions query the collection without downloading photos or documents',async()=>{
  for(const extra of [{photo:[{file_id:'large'}]},{document:{file_id:'bad',file_name:'unsupported.exe',file_size:90_000_000}}]){
    const f=fixture({recipient:'docfoo'});try{
      await f.service.handleUpdate(f.message(undefined,{caption:'Find the recipe',...extra}));await until(()=>f.run);
      assert.equal(f.run.recipient,'docfoo');assert.equal(f.run.text,'Find the recipe');assert.deepEqual(f.run.files,[]);assert.equal(f.downloads.length,0);await f.finish();
    }finally{await f.close();}
  }
});
test('a selected DocFoo album becomes one direct query and ignores every attachment',async()=>{
  const f=fixture({recipient:'docfoo'});try{
    for(let i=0;i<2;i++)await f.service.handleUpdate(f.message(undefined,{caption:i?'Compare them.':'Find examples.',media_group_id:'docfoo-album',photo:[{file_id:'large'}]}));
    await until(()=>f.run);assert.equal(f.runCount,1);assert.equal(f.run.recipient,'docfoo');assert.equal(f.run.text,'Find examples.\n\nCompare them.');assert.equal(f.downloads.length,0);assert.deepEqual(f.run.files,[]);await f.finish();
  }finally{await f.close();}
});
test('DocFoo selection cannot bypass authorization, stale-message checks or update deduplication',async()=>{
  const f=fixture({recipient:'docfoo'});try{
    await f.service.handleUpdate(f.message('dfq secret',{from:{id:7,first_name:'Other'},chat:{id:7,type:'private'}}));
    await f.service.handleUpdate(f.message('dfq secret',{chat:{id:42,type:'group'}}));
    await f.service.handleUpdate(f.message('dfq old',{date:(now-20*60000)/1000}));assert.equal(f.runCount,0);
    const incoming=f.message('dfq Work');await f.service.handleUpdate(incoming);await until(()=>f.run);await f.service.handleUpdate(incoming);assert.equal(f.runCount,1);assert.equal(f.run.recipient,'docfoo');await f.finish();
  }finally{await f.close();}
});
test('DocFoo uses the same one-active-request rule, with accurate status and request-scoped Stop',async()=>{
  const f=fixture({recipient:'docfoo'});try{
    await f.start('first question');await f.service.handleUpdate(f.message('second'));await f.service.handleUpdate(f.message('dfq third'));assert.equal(f.runCount,1);
    await f.service.handleUpdate(f.message('/status'));assert.ok(f.calls.some(c=>c.payload.text==='DocFoo is working…'));
    await f.service.handleUpdate(f.message('/stop'));await until(()=>!f.service.busy);assert.equal(f.run.signal.aborted,true);
    assert.ok(f.calls.some(c=>c.payload.text?.startsWith('Stopping DocFoo’s current query.')));assert.equal(f.saved.interrupted,false);
    await f.select('chief');await f.service.handleUpdate(f.message('Chief task'));await until(()=>f.runCount===2);
    await f.service.handleUpdate(f.message('dfq fourth'));assert.equal(f.runCount,2);assert.equal(f.run.recipient,'chief');await f.finish();
  }finally{await f.close();}
});
test('empty DocFoo questions and retrieval failures return guidance without falling back to Chief',async()=>{
  const f=fixture({recipient:'docfoo'});try{
    await f.service.handleUpdate(f.message(undefined,{photo:[{file_id:'ignored'}]}));await until(()=>!f.service.busy);assert.equal(f.runCount,0);assert.ok(f.calls.some(c=>c.payload.text?.includes('Add a question')));
    await f.start('Query');f.run.reject(new Error('Select an available knowledge graph in DocFoo’s space.'));await until(()=>!f.service.busy);
    assert.equal(f.runCount,1);assert.equal(f.run.recipient,'docfoo');assert.ok(f.calls.some(c=>c.payload.text?.includes('Select an available knowledge graph')));assert.equal(f.saved.interrupted,false);
  }finally{await f.close();}
});
test('dfq in attachment contents and custom clarification answers never changes their routing',async()=>{
  const f=fixture();try{
    f.api.download=async()=>Buffer.from('dfq in an attached file is not an owner trigger');
    await f.service.handleUpdate(f.message(undefined,{caption:'Read this',document:{file_id:'file',file_name:'source.txt'}}));await until(()=>f.run);
    assert.equal(f.run.recipient,'chief');assert.equal(f.run.files[0].bytes.toString(),'dfq in an attached file is not an owner trigger');
    await f.ready();f.setQuestions([batch([question('custom')])]);await f.service.syncInteractions();let card=[...f.messages.values()].find(m=>m.text?.includes('Choose custom'));
    await f.press(card,'Other: type an answer');const prompt=[...f.messages.values()].find(m=>m.reply_markup?.force_reply);
    await f.service.handleUpdate(f.message('Use dfq here',{reply_to_message:{message_id:prompt.message_id}}));card=f.messages.get(card.message_id);await f.press(card,'Confirm answers');
    assert.deepEqual(f.answers[0],[{questionId:'custom',values:[],custom:'Use dfq here'}]);assert.equal(f.runCount,1);await f.finish();
  }finally{await f.close();}
});
test('Engine gateway targets only DocFoo, adds no delivery prompt and preserves signal/queue isolation',async()=>{
  const runs=[],finished=[],controller=new AbortController(),store={data:{bots:[],handoffs:[]}};
  const task={root:{id:'docfoo-root'},botId:DOCFOO_ID};
  const engine={
    isBusy:id=>{assert.equal(id,DOCFOO_ID);return true;},
    collaboration:{task:(id,signal)=>{assert.equal(id,DOCFOO_ID);assert.equal(signal,controller.signal);return task;},finish:item=>finished.push(item)},
    run:async(...args)=>{runs.push(args);task.docfooQueryId='exact-query';return 'Original DocFoo answer';},
    docfoo:{evidence:id=>{assert.equal(id,'exact-query');return {figures:[{path:'paper/assets/f.png',url:'file:///bound/f.png',absolutePath:'never delivered'}]};}},observeTasks:()=>()=>{},
  };
  const gateway=engineGateway(engine,store),run=gateway.begin('Exact question',[],controller.signal,'docfoo');
  assert.equal(run.rootId,'docfoo-root');assert.match(run.activity,/Queued behind DocFoo/);assert.deepEqual(await run.result,{text:'Original DocFoo answer',docfoo:{queryId:'exact-query',figures:[{path:'paper/assets/f.png',url:'file:///bound/f.png',markdown:undefined}]}});
  assert.deepEqual(runs,[[DOCFOO_ID,'Exact question',undefined,task]]);assert.deepEqual(finished,[task]);assert.deepEqual(store.data.handoffs,[]);
  runs.length=finished.length=0;controller.abort();await assert.rejects(gateway.begin('Stopped',[],controller.signal,'docfoo').result);assert.equal(runs.length,0);assert.deepEqual(finished,[task]);
});

test('Chief answers and detached summaries render Markdown, while approval details stay literal',async()=>{
  const f=fixture();try{
    await f.ready();await f.start();f.setApprovals([{...approval('literal'),description:'**Literal action details**',args:'`do_not_execute()`'}]);await f.service.syncInteractions();
    const card=f.calls.find(call=>call.payload.text?.startsWith('Approval needed')).payload;assert.ok(card.text.includes('**Literal action details**'));assert.equal(card.entities,undefined);assert.equal(card.parse_mode,undefined);
    f.setApprovals([]);f.setBackground('root-1',[detached()]);f.run.resolve('**Dispatched** to Writer.');await until(()=>!f.service.active);
    f.setBackground('root-1',[]);f.emit({type:'reply',rootId:'root-1',taskId:'report',botId:'chief',text:'## Finished\n\nA _formatted_ summary with `code`.'});await until(()=>!f.service.busy);
    const replies=f.calls.filter(call=>['Dispatched to Writer.','Finished\n\nA formatted summary with code.'].includes(call.payload.text)).map(call=>call.payload);
    assert.equal(replies.length,2);assert.deepEqual(replies[0].entities,[{type:'bold',offset:0,length:10}]);assert.deepEqual(replies[1].entities.map(entity=>entity.type),['bold','italic','code']);
    assert.ok(replies.every(reply=>reply.link_preview_options.is_disabled&&reply.parse_mode===undefined));assert.equal(f.runCount,1);
  }finally{await f.close();}
});

test('selected DocFoo delivers formatted text and only exact-query embedded figures in answer order',async()=>{
  const f=fixture({recipient:'docfoo'});try{
    await f.start('dfq diagrams');f.run.resolve({text:'**Main diagram**\n\n![Main](paper/assets/main.png)\n\nWhat it shows.\n\n![Detail](paper/assets/detail.png)\n\nAgain ![Same](paper/assets/main.png).',docfoo:{queryId:'query-one',figures:[{path:'paper/assets/main.png'},{path:'paper/assets/detail.png'},{path:'paper/assets/not-embedded.png'}]}});await until(()=>!f.service.busy);
    assert.deepEqual(f.deliveries.map(item=>item.kind),['text','photo','text','photo','text']);assert.deepEqual(f.uploads.map(item=>item.name),['main.png','detail.png']);assert.deepEqual(f.uploads.map(item=>item.options.caption),['Figure 1 · Main','Figure 2 · Detail']);
    assert.deepEqual(f.figureReads,[{queryId:'query-one',path:'paper/assets/main.png'},{queryId:'query-one',path:'paper/assets/detail.png'}]);assert.deepEqual(f.uploads[0].bytes,png);
    const replies=f.calls.filter(call=>call.method==='sendMessage').map(call=>call.payload);assert.equal(replies[0].text,'Main diagram');assert.equal(replies[0].entities[0].type,'bold');assert.ok(replies.at(-1).text.includes('[Figure 1]'));assert.ok(replies.every(reply=>!reply.text.includes('![')));
    assert.ok(f.calls.some(call=>call.method==='sendChatAction'&&call.payload.action==='upload_photo'));assert.equal(f.runCount,1);assert.equal(f.saved.interrupted,false);
  }finally{await f.close();}
});

test('missing or unauthorized DocFoo images cannot gain file access or discard the rest of the answer',async()=>{
  const f=fixture({recipient:'docfoo'});try{
    f.gateway.readDocfooFigure=(id,rel)=>{f.figureReads.push({queryId:id,path:rel});throw new Error('Figure missing.');};
    await f.start('dfq diagrams');f.run.resolve({text:'Before.\n\n![Missing](paper/assets/main.png)\n\nAfter.\n\n![Unsafe](../secret.png)',docfoo:{queryId:'query-one',figures:[{path:'paper/assets/main.png'}]}});await until(()=>!f.service.busy);
    assert.deepEqual(f.figureReads,[{queryId:'query-one',path:'paper/assets/main.png'}]);assert.equal(f.uploads.length,0);assert.equal(f.runCount,1);
    const text=f.calls.filter(call=>call.method==='sendMessage').map(call=>call.payload.text).join('\n');assert.ok(text.includes('Before.'));assert.ok(text.includes('After.'));assert.ok(text.includes('Figure missing.'));assert.ok(text.includes('[Figure unavailable: Unsafe]'));assert.equal(text.includes('Couldn’t finish'),false);
  }finally{await f.close();}
});

test('figures outside Telegram photo constraints use the original document without loss',async()=>{
  const f=fixture({recipient:'docfoo'});try{
    const wide=Buffer.from(png);wide.writeUInt32BE(4000,16);wide.writeUInt32BE(100,20);f.gateway.readDocfooFigure=()=>({name:'wide.png',bytes:wide});
    await f.start('dfq wide figure');f.run.resolve({text:'![Wide](paper/wide.png)',docfoo:{queryId:'query-wide',figures:[{path:'paper/wide.png'}]}});await until(()=>!f.service.busy);
    assert.equal(f.uploads.length,1);assert.equal(f.uploads[0].options.kind,'document');assert.deepEqual(f.uploads[0].bytes,wide);assert.equal(f.runCount,1);
  }finally{await f.close();}
});

test('an explicit photo rejection falls back to the original once; ambiguous failures never retry uploads',async()=>{
  for(const explicit of [true,false]){
    const f=fixture();try{
      const original=f.api.upload,kinds=[];f.api.upload=async(...args)=>{kinds.push(args[4].kind);if(args[4].kind==='photo')throw explicit?new TelegramApiError(400):new Error('Ambiguous network failure');return original(...args);};
      await f.select('docfoo');await f.start('figure');f.run.resolve({text:'![Diagram](paper/f.png)\n\nStill readable.',docfoo:{queryId:'q',figures:[{path:'paper/f.png'}]}});await until(()=>!f.service.busy);
      assert.deepEqual(kinds,explicit?['photo','document']:['photo']);assert.equal(f.uploads.length,explicit?1:0);assert.equal(f.runCount,1);assert.ok(f.calls.some(call=>call.payload.text==='Still readable.'));
      if(!explicit)assert.ok(f.calls.some(call=>call.payload.text?.includes('Ambiguous network failure')));
    }finally{await f.close();}
  }
});

test('Stop aborts an in-flight DocFoo photo and prevents later text or figure delivery',async()=>{
  const f=fixture({recipient:'docfoo'});let uploading,signal;try{
    f.api.upload=async(_chat,_name,_bytes,currentSignal)=>{uploading=true;signal=currentSignal;await new Promise((resolve,reject)=>currentSignal.addEventListener('abort',()=>reject(new Error('photo stopped')),{once:true}));};
    await f.start('dfq diagrams');f.run.resolve({text:'![First](paper/first.png)\n\nDo not send later.\n\n![Second](paper/second.png)',docfoo:{queryId:'q',figures:[{path:'paper/first.png'},{path:'paper/second.png'}]}});await until(()=>uploading);
    await f.service.handleUpdate(f.message('/stop'));await until(()=>!f.service.busy);assert.equal(signal.aborted,true);assert.equal(f.run.signal.aborted,true);assert.equal(f.figureReads.length,1);assert.equal(f.runCount,1);assert.equal(f.saved.interrupted,false);
    assert.equal(f.calls.some(call=>call.payload.text==='Do not send later.'),false);
  }finally{await f.close();}
});

test('explicit entity rejection retries readable text, while ambiguous sends never repeat an answer',async()=>{
  for(const explicit of [true,false]){
    const f=fixture();try{
      const original=f.api.call;let attempts=0;f.api.call=async(method,payload,signal)=>{if(method==='sendMessage'&&payload.text==='Formatted answer'){attempts++;if(payload.entities)throw explicit?new TelegramApiError(400):new Error('Ambiguous send');}return original(method,payload,signal);};
      await f.start();f.run.resolve('**Formatted** answer');await until(()=>!f.service.busy);assert.equal(attempts,explicit?2:1);assert.equal(f.runCount,1);
      if(explicit){const result=f.calls.find(call=>call.payload.text==='Formatted answer').payload;assert.equal(result.entities,undefined);assert.ok(!result.text.includes('**'));}
    }finally{await f.close();}
  }
});
