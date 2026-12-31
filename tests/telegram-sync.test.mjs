import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { TelegramService } from '../dist/main/integrations/telegram/service.js';
import { TelegramSyncQueue, TelegramSyncStorage, syncMessageKey } from '../dist/main/integrations/telegram/sync-queue.js';
import { engineGateway } from '../dist/main/integrations/telegram/engine-gateway.js';
import { telegramAction } from '../dist/main/integrations/telegram/index.js';
import { telegramRequest } from '../dist/main/integrations/telegram/request.js';
import { toMessages } from '../dist/main/chat/messages.js';
import { DOCFOO_ID } from '../dist/shared/docfoo/docfoo.js';
import { DELIVERY_CONTEXT, DELIVERY_NOTES } from '../dist/shared/chat/delivery-context.js';

const token='123456789:'+ 'a'.repeat(35),owner={userId:42,chatId:42,name:'Owner'};
const bots=[{id:'chief-id',name:'Chief',handle:'chief',kind:'chief'},{id:DOCFOO_ID,name:'DocFoo',handle:'docfoo',kind:'docfoo'},{id:'writer-id',name:'Writer',handle:'writer',kind:'bot'}];
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jMZkAAAAASUVORK5CYII=','base64');
const pause=()=>new Promise(resolve=>setTimeout(resolve,5));
async function until(fn){for(let i=0;i<300;i++){if(fn())return;await pause();}throw new Error('Fixture timed out');}
function fixture({enabled=true,paired=true,recipient}={}){
  let connection={token,botId:99,botUsername:'PiKinsBot',offset:0,enabled,owner:paired?owner:undefined,recipient},syncData,service,observer,run,update=0,id=100,activeBot='chief-id';
  const calls=[],uploads=[],runs=[],figureReads=[],histories=new Map();
  const storage={available:()=>true,read:()=>structuredClone(connection),save:value=>{connection=structuredClone(value);}};
  const syncStorage={read:()=>structuredClone(syncData),save:value=>{syncData=structuredClone(value);}};
  const api={
    async call(method,payload={},signal){
      calls.push({method,payload:structuredClone(payload)});
      if(method==='getUpdates'){
        if(!calls.some(call=>call!==calls.at(-1)&&call.method==='getUpdates'&&call.signal===signal)){calls.at(-1).signal=signal;return [];}
        await new Promise(resolve=>signal.aborted?resolve():signal.addEventListener('abort',resolve,{once:true}));return [];
      }
      if(method==='getMe')return {id:99,is_bot:true,username:'PiKinsBot'};
      if(method==='getWebhookInfo')return {url:''};
      return {message_id:payload.message_id??++id,chat:{id:payload.chat_id,type:'private'},date:Date.now()/1000,...payload};
    },
    async download(){return Buffer.from('owner file');},
    async upload(chatId,name,bytes,signal,options){uploads.push({chatId,name,bytes:Buffer.from(bytes),options});},
  };
  const gateway={
    bots:()=>bots,
    select:async value=>{activeBot=value;},
    history:async botId=>structuredClone(histories.get(botId)??[]),
    reply:message=>message.docfooQueryId?{text:message.text,docfoo:{queryId:message.docfooQueryId,figures:[{path:'paper/assets/figure.png'}]}}:message.text,
    begin(text,files,signal,recipient){let resolve,reject;const result=new Promise((a,b)=>{resolve=a;reject=b;});run={rootId:'telegram-'+(runs.length+1),text,files,signal,recipient,resolve,reject};runs.push(run);signal.addEventListener('abort',()=>reject(new Error('stopped')),{once:true});return {rootId:run.rootId,result};},
    observe:fn=>{observer=fn;return()=>{observer=undefined;};},
    pending:()=>({approvals:[],questions:[]}),approve:()=>false,answer:()=>false,cancelQuestion:()=>false,
    botName:botId=>bots.find(bot=>bot.id===botId)?.name??'Bot',
    readFile:(botId,id)=>({name:id+'.txt',bytes:Buffer.from('original '+botId)}),
    readImage:(botId,id)=>({name:id+'.png',bytes:Buffer.from('image '+botId)}),
    readDocfooFigure:(queryId,path)=>{figureReads.push({queryId,path});return {name:'figure.png',bytes:png};},
  };
  const create=()=>new TelegramService(storage,gateway,()=>api,Date.now,0,1000,syncStorage);service=create();
  const message=(text,user=42)=>({update_id:update++,message:{message_id:++id,date:Date.now()/1000,chat:{id:user,type:'private'},from:{id:user,first_name:'Owner'},text}});
  return {api,gateway,storage,syncStorage,histories,calls,uploads,runs,figureReads,message,
    get service(){return service;},get run(){return run;},get connection(){return connection;},get syncData(){return syncData;},get activeBot(){return activeBot;},
    texts:()=>calls.filter(call=>call.method==='sendMessage').map(call=>call.payload.text),
    emit:event=>observer?.({rootId:'desktop',taskId:'desktop',botId:'chief-id',...event}),
    async ready(){service.start();await until(()=>service.state().connected);await until(()=>!service.busy);},
    async restart(nextConnection){await service.dispose();if(nextConnection)storage.save(nextConnection);service=create();},
    async close(){run?.resolve('Done');await service.dispose();},
  };
}
const input=(text,time=1)=>({role:'user',text,time});
const reply=(text,time=2)=>({type:'response',response:{id:'reply',text,time,state:'done'},chatVisible:true});

test('selected desktop chat mirrors both sides, but no reasoning, private peer text or other bot chat',async()=>{
  const f=fixture();try{
    await f.ready();f.emit({type:'message',message:input('Hello from desktop')});
    f.emit({type:'response',response:{id:'reply',text:'draft',time:2,state:'streaming'}});
    f.emit({...reply('PRIVATE PEER'),chatVisible:false});f.emit({...reply('OTHER BOT'),botId:'writer-id'});
    f.emit({type:'activity',activity:'private tool arguments'});f.emit(reply('**Desktop answer**'));
    await until(()=>f.texts().length===2&&!f.service.busy);
    assert.deepEqual(f.texts(),['You · Chief\n\nHello from desktop','Chief\n\nDesktop answer']);
    assert.equal(f.calls.find(call=>call.payload.text==='Chief\n\nDesktop answer').payload.entities[0].type,'bold');
    assert.equal(f.service.state().pendingMessages,0);
  }finally{await f.close();}
});

test('paused outgoing messages survive service restart and deliver once on resume',async()=>{
  const f=fixture({enabled:false});try{
    f.emit({type:'message',message:input('Queued while paused')});f.emit(reply('Saved answer'));
    assert.equal(f.calls.length,0);assert.equal(f.syncData.pending.length,2);
    await f.restart();assert.equal(f.service.state().pendingMessages,2);
    await f.service.setEnabled(true);await until(()=>f.texts().length===2&&!f.service.busy);
    await f.service.syncHistory();assert.deepEqual(f.texts(),['You · Chief\n\nQueued while paused','Chief\n\nSaved answer']);
  }finally{await f.close();}
});

test('recent history sync filters hidden output, shares attachments once and deduplicates live/history identities',async()=>{
  const f=fixture();try{
    const file={id:'report',name:'report.txt',kind:'text'};
    f.histories.set('chief-id',[input('Earlier question'),{role:'tool',text:'SECRET TOOL'},{role:'assistant',text:'Earlier answer',time:2},{role:'assistant',text:'partial live',responseState:'streaming',time:3},{role:'files',text:'',files:[file],time:4}]);
    await f.ready();assert.deepEqual(f.texts(),['You · Chief\n\nEarlier question','Chief\n\nEarlier answer']);assert.equal(f.uploads.length,1);
    await f.service.syncHistory();f.emit(reply('Earlier answer'));f.emit({type:'artifacts',files:[file]});await pause();
    assert.equal(f.texts().length,2);assert.equal(f.uploads.length,1);
    await f.service.handleUpdate(f.message('/sync'));await until(()=>!f.service.busy);assert.equal(f.texts().filter(text=>text.includes('Earlier answer')).length,1);
  }finally{await f.close();}
});

test('/bot offers an owner-only inline picker, switches the app selection and queries DocFoo without dfq',async()=>{
  const f=fixture();try{
    await f.ready();await f.service.handleUpdate(f.message('/bot'));
    const card=f.calls.find(call=>call.payload.reply_markup?.inline_keyboard).payload,button=card.reply_markup.inline_keyboard.flat().find(button=>button.text.includes('DocFoo'));
    const press=user=>({update_id:f.message('').update_id,callback_query:{id:'callback',from:{id:user,first_name:'Owner'},message:{message_id:f.service.picker.messageId,chat:{id:user,type:'private'}},data:button.callback_data}});
    await f.service.handleUpdate(press(7));assert.equal(f.service.state().recipient,'chief-id');
    await f.service.handleUpdate(press(42));assert.equal(f.service.state().recipient,DOCFOO_ID);assert.equal(f.activeBot,DOCFOO_ID);
    await f.service.handleUpdate(f.message('What does the collection say?'));await until(()=>f.run);
    assert.equal(f.run.recipient,'docfoo');assert.equal(f.run.text,'What does the collection say?');assert.deepEqual(f.run.files,[]);
    f.run.resolve('DocFoo answer');await until(()=>!f.service.busy);
  }finally{await f.close();}
});

test('/bot @handle routes ordinary teammates and /bot chief restores Chief without another token',async()=>{
  const f=fixture();try{
    await f.ready();await f.service.handleUpdate(f.message('/bot @writer'));assert.equal(f.service.state().recipient,'writer-id');
    await f.service.handleUpdate(f.message('Write this'));await until(()=>f.run);assert.equal(f.run.recipient,'writer-id');
    await f.service.handleUpdate(f.message('/bot docfoo'));assert.equal(f.service.state().recipient,'writer-id');assert.equal(f.run.signal.aborted,false);
    f.run.resolve('Written');await until(()=>!f.service.busy);await f.service.handleUpdate(f.message('/bot CHIEF'));assert.equal(f.service.state().recipient,'chief-id');
    assert.equal(f.connection.token,token);assert.equal(f.connection.owner.userId,42);
  }finally{await f.close();}
});

test('token setup defaults to Chief; /bot selection survives Pause/Resume and app restart',async()=>{
  const f=fixture();try{
    await f.ready();await f.service.setRecipient(DOCFOO_ID);assert.equal(f.service.state().recipient,DOCFOO_ID);
    await f.service.configure(token);await until(()=>f.service.state().connected&&!f.service.busy);
    assert.equal(f.service.state().recipient,'chief-id');assert.equal(f.service.state().owner.userId,42);
    await f.service.setRecipient(DOCFOO_ID);await f.service.setEnabled(false);await f.service.setEnabled(true);
    await until(()=>f.service.state().connected&&!f.service.busy);assert.equal(f.service.state().recipient,DOCFOO_ID);
    await f.restart();await f.ready();assert.equal(f.service.state().recipient,DOCFOO_ID);
  }finally{await f.close();}
});

test('new pairing starts with Chief even if an unpaired connection held another recipient',async()=>{
  const f=fixture({paired:false,recipient:DOCFOO_ID});try{
    const code=new URL(f.service.newPairing().pairing.url).searchParams.get('start');
    await f.service.handleUpdate(f.message('/start '+code));await f.service.confirmPairing();
    assert.equal(f.service.state().recipient,'chief-id');assert.equal(f.service.state().owner.userId,42);
  }finally{await f.close();}
});

test('desktop IPC no longer exposes bot switching or manual history export',async()=>{
  const f=fixture(),hooks={confirmDisconnect:async()=>true,open:async()=>{}};try{
    await assert.rejects(telegramAction(f.service,'telegram:recipient',{botId:DOCFOO_ID},hooks),/Unknown Telegram action/);
    await assert.rejects(telegramAction(f.service,'telegram:sync',{},hooks),/Unknown Telegram action/);
    assert.equal(f.calls.length,0);assert.equal(f.service.state().recipient,'chief-id');
  }finally{await f.close();}
});

test('Telegram-originated input and streamed answers do not echo during later history sync',async()=>{
  const f=fixture();try{
    await f.ready();await f.service.handleUpdate(f.message('Phone question'));await until(()=>f.run);
    const question=input('Phone question',10);f.emit({type:'message',rootId:f.run.rootId,message:question});
    f.emit({...reply('Phone answer',11),rootId:f.run.rootId,taskId:f.run.rootId});
    f.run.resolve('Phone answer');await until(()=>!f.service.busy);
    f.histories.set('chief-id',[question,{role:'assistant',text:'Phone answer',time:11}]);await f.service.syncHistory();await pause();
    assert.equal(f.texts().filter(text=>text.includes('Phone answer')).length,1);assert.equal(f.texts().some(text=>text.includes('You ·')),false);
  }finally{await f.close();}
});

test('DocFoo desktop figures use exact query evidence and its finalized history timestamp does not duplicate the answer',async()=>{
  const f=fixture();try{
    await f.ready();await f.service.setRecipient(DOCFOO_ID);
    const text='Answer\n\n![Diagram](paper/assets/figure.png)';f.emit({...reply(text,10),botId:DOCFOO_ID,response:{id:'query-one',text,time:10,state:'done'}});
    await until(()=>f.uploads.length===1&&!f.service.busy);
    f.histories.set(DOCFOO_ID,[{role:'assistant',text,time:99,docfooQueryId:'query-one'}]);await f.service.syncHistory();await pause();
    assert.equal(f.uploads.length,1);assert.deepEqual(f.figureReads,[{queryId:'query-one',path:'paper/assets/figure.png'}]);
  }finally{await f.close();}
});

test('unpaired connections never capture local chat and disconnect clears pending private data',async()=>{
  const f=fixture({paired:false,enabled:false});try{
    f.emit({type:'message',message:input('Keep local')});assert.equal(f.service.state().pendingMessages,0);
    await f.restart({...f.connection,owner});f.emit({type:'message',message:input('Queued')});assert.equal(f.service.state().pendingMessages,1);
    await f.service.disconnect();assert.equal(f.syncData,undefined);assert.equal(f.connection,undefined);
  }finally{await f.close();}
});

test('changing the paired Telegram identity cannot send the old owner’s queued chat',async()=>{
  const f=fixture({enabled:false});try{
    f.emit({type:'message',message:input('Old private chat')});assert.equal(f.syncData.pending.length,1);
    await f.restart({...f.connection,owner:{userId:7,chatId:7,name:'New owner'}});assert.equal(f.service.state().pendingMessages,0);
  }finally{await f.close();}
});

test('durable per-part cursors retain unsent tails and uncertain crash delivery is never replayed',()=>{
  let data;const storage={read:()=>structuredClone(data),save:value=>{data=structuredClone(value);}};
  const queue=new TelegramSyncQueue(storage),key=syncMessageKey('chief-id',input('Long message'));
  queue.bind('99:42:42');queue.add({key,botId:'chief-id',parts:[{kind:'text',text:'First',entities:[]},{kind:'text',text:'Second',entities:[]}]});queue.attempting();
  const reopened=new TelegramSyncQueue(storage);assert.equal(reopened.first.attempting,true);reopened.advance();assert.equal(reopened.first.parts[reopened.first.cursor].text,'Second');
  reopened.attempting();reopened.retry();assert.equal(reopened.first.attempting,false);reopened.advance();assert.equal(reopened.size,0);assert.equal(reopened.has(key),true);
});

test('identical DocFoo questions created in the same millisecond retain distinct conversation identities',()=>{
  const first={id:'query-one:question',role:'user',text:'Same question',time:1},second={...first,id:'query-two:question'};
  assert.notEqual(syncMessageKey(DOCFOO_ID,first),syncMessageKey(DOCFOO_ID,second));
});

test('sync queue is OS-encrypted, machine-local and rejects corrupt persisted metadata',()=>{
  const root=mkdtempSync(path.join(os.tmpdir(),'pikins-sync-'));let available=true;
  const cipher={available:()=>available,encrypt:value=>Buffer.from(value.split('').reverse().join('')),decrypt:value=>value.toString().split('').reverse().join('')};
  try{
    const storage=new TelegramSyncStorage(root,cipher),queue=new TelegramSyncQueue(storage);queue.bind('99:42:42');
    queue.add({key:syncMessageKey('chief-id',input('Private content')),botId:'chief-id',parts:[{kind:'text',text:'Private content',entities:[]}]});
    assert.equal(readFileSync(path.join(root,'telegram','sync.dpapi'),'utf8').includes('Private content'),false);assert.equal(new TelegramSyncQueue(storage).size,1);
    available=false;assert.throws(()=>storage.read(),/secure storage/);assert.throws(()=>storage.save({version:1,pending:[],seen:[]}),/secure storage/);storage.save(undefined);
    available=true;storage.save({version:1,pending:[{key:'invalid'}],seen:[]});assert.throws(()=>storage.read(),/invalid/);
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('the gateway uses a teammate’s existing session, and rejects missing bots without falling back to Chief',async()=>{
  const runs=[],finished=[],task={root:{id:'root'},id:'task'},store={data:{bots:bots.map(bot=>({...bot,role:bot.kind==='chief'?'chief':'bot'})),handoffs:[]}};
  const sources=[],engine={isBusy:()=>false,collaboration:{task:(...args)=>{sources.push(args[5]);return task;},finish:value=>finished.push(value)},run:async(...args)=>{runs.push(args);return 'Writer result';},observeTasks:()=>()=>{}};
  const gateway=engineGateway(engine,store),run=gateway.begin('Exact text',[],new AbortController().signal,'writer-id');assert.equal(await run.result,'Writer result');assert.equal(runs[0][0],'writer-id');assert.equal(runs[0][5],'Exact text');assert.equal(runs[0][1],'Exact text');assert.deepEqual(sources,['telegram']);assert.deepEqual(finished,[task]);
  assert.throws(()=>gateway.begin('Never reroute',[],new AbortController().signal,'deleted'),/unavailable/);
  assert.deepEqual(telegramRequest('Ordinary query','writer-id'),{recipient:'writer-id',text:'Ordinary query'});
});

test('delivery events are explicitly app-authored, separate from unmodified user text',()=>{
  const event={role:'custom',customType:DELIVERY_CONTEXT,content:DELIVERY_NOTES.telegram,display:true,details:{source:'telegram',timestamp:1},timestamp:1};
  assert.deepEqual(toMessages([event,{role:'user',content:'Actual question',timestamp:2}]).map(({role,text})=>({role,text})),[{role:'delivery',text:DELIVERY_NOTES.telegram},{role:'user',text:'Actual question'}]);
});
