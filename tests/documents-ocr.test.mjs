import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readdirSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AgentSession, SessionManager } from '@earendil-works/pi-coding-agent';
import { Documents } from '../dist/main/documents/documents.js';
import { PythonRuntime } from '../dist/main/runtime/python-runtime.js';
import { ChatFiles } from '../dist/main/media/chat-files.js';
import { Store, createBot, closeStores, profileText, writeProfile, settleProfiles, blockWrites, unblockWrites } from './profile-fixture.mjs';
import { coreSystemPrompt } from '../dist/main/agents/system-prompt.js';
import { activityForTool } from '../dist/main/agents/activity.js';

const model={id:'main-model',provider:'main-provider',input:['text','image'],maxTokens:8192};
const usage=()=>({input:100,output:10,cacheRead:0,cacheWrite:0,totalTokens:110,cost:{input:.01,output:.001,cacheRead:0,cacheWrite:0,total:.011}});
const response=(text,stopReason='stop')=>({content:[{type:'text',text}],stopReason,usage:usage()});
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function fixture(fn){
 const root=mkdtempSync(path.join(os.tmpdir(),'pikins-ocr-')),store=new Store(root),bot=store.bot(store.data.activeBotId),files=new ChatFiles(root),python=new PythonRuntime(root);
 const media={put:async()=>{throw new Error('OCR must never publish an image');},trackDraft:()=>{throw new Error('OCR must not retain images');},retain:()=>{throw new Error('OCR must not retain images');}};
 const service=new Documents(python,files,media,root),ref=files.put(bot.id,'scanned.pdf',Buffer.from('%PDF-1.7\nOriginal scan'),true),batches=[];
 mkdirSync(path.dirname(python.executable),{recursive:true});writeFileSync(python.executable,'fixture');python.hasDocuments=async()=>true;
 python.run=async(args)=>{
  assert.equal(args[2],'render');const pages=JSON.parse(args[6]);batches.push(pages);assert.ok(pages.length<=8);
  const directory=path.dirname(args[5]);for(const page of pages)writeFileSync(path.join(directory,`page-${page}.png`),`PRIVATE_PAGE_${page}`);
  writeFileSync(args[5],JSON.stringify({files:pages.map(page=>`page-${page}.png`),totalPages:100}));return {code:0,output:''};
 };
 const gate={request:async()=>{throw new Error('Ready read-only OCR must not request code execution approval');}};
 const tool=(connection,available=()=>[ref],target=bot)=>service.tools(target,gate,available,()=>connection).find(t=>t.name==='ocr_pdf_pages');
 try{await fn({root,store,bot,files,python,service,ref,batches,tool});}finally{await service.shutdown();await closeStores(root);rmSync(root,{recursive:true,force:true});}
}

test('30-page OCR privately renders bounded batches and returns ordered text only with native tool usage',()=>fixture(async({root,store,bot,files,service,ref,batches,tool})=>{
 const before=store.data.bots.length;let active=0,peak=0,calls=0;
 const runtime={completeSimple:async(selected,context)=>{
  assert.equal(selected,model);active++;peak=Math.max(peak,active);calls++;
  const content=context.messages[0].content;assert.equal(content.filter(p=>p.type==='image').length,1);const page=Number(Buffer.from(content[1].data,'base64').toString().replace('PRIVATE_PAGE_',''));
  await delay((page%4)+1);active--;return response(`Transcription ${page}`);
 }};
 const result=await tool({model,runtime}).execute('ocr',{id:ref.id,pages:Array.from({length:30},(_,i)=>30-i)});
 assert.equal(result.isError,undefined);assert.ok(result.content.every(p=>p.type==='text'));assert.equal(result.details.chatImages,undefined);assert.equal(calls,30);assert.equal(peak,4);
 const payload=JSON.parse(result.content[0].text);assert.equal(payload.totalPages,100);assert.deepEqual(payload.pages.map(p=>p.page),Array.from({length:30},(_,i)=>i+1));assert.ok(payload.pages.every(p=>p.status==='ok'&&p.text===`Transcription ${p.page}`));assert.deepEqual(batches.map(b=>b.length),[8,8,8,6]);
 assert.equal(result.details.ocrModel,'main-provider/main-model');assert.equal(result.usage.input,3000);assert.equal(result.usage.output,300);
 assert.equal(store.data.bots.length,before);assert.equal(existsSync(path.join(root,'sessions')),false);assert.deepEqual(readdirSync(service.scratch),[]);assert.equal(files.read(bot.id,ref).toString(),'%PDF-1.7\nOriginal scan');assert.ok(!JSON.stringify(result).includes('PRIVATE_PAGE_'));
 const manager=SessionManager.inMemory();manager.appendMessage({role:'toolResult',toolName:'ocr_pdf_pages',toolCallId:'ocr',...result,isError:false,timestamp:Date.now()});
 const stats=AgentSession.prototype.getSessionStats.call({sessionManager:manager,getContextUsage:()=>({tokens:42,contextWindow:10000,percent:.42})});assert.equal(stats.tokens.input,3000);assert.equal(stats.contextUsage.tokens,42);assert.ok(Math.abs(stats.cost-.33)<1e-8);
}));

test('OCR reports per-page failures and partial output without discarding successful pages or usage',()=>fixture(async({ref,tool})=>{
 const runtime={completeSimple:async(_model,context)=>{
  const page=Number(Buffer.from(context.messages[0].content[1].data,'base64').toString().replace('PRIVATE_PAGE_',''));
  if(page===2)return {...response('','error'),errorMessage:'Provider failure'};
  return response(`Page ${page}`,page===3?'length':'stop');
 }};
 const result=await tool({model,runtime}).execute('ocr',{id:ref.id,pages:[1,2,3]});assert.equal(result.isError,undefined);assert.deepEqual(JSON.parse(result.content[0].text).pages.map(p=>p.status),['ok','error','incomplete']);assert.deepEqual(result.details.completedPages,[1]);assert.equal(result.usage.input,300);
 const allFailed=await tool({model,runtime}).execute('ocr',{id:ref.id,pages:[2]});assert.equal(allFailed.isError,true);assert.equal(allFailed.usage.input,100);
}));

test('OCR rejects unsupported models, non-PDF/foreign files and invalid page requests before rendering/model calls',()=>fixture(async({files,bot,ref,batches,tool})=>{
 let calls=0;const connection={model,runtime:{completeSimple:async()=>{calls++;return response('text');}}};
 for(const pages of [[],[0],[1,1],[1.5],Array.from({length:33},(_,i)=>i+1)])assert.equal((await tool(connection).execute('bad',{id:ref.id,pages})).isError,true);
 const unsupported=await tool({...connection,model:{...model,input:['text']}}).execute('bad',{id:ref.id,pages:[1]});assert.equal(unsupported.isError,true);assert.match(unsupported.content[0].text,/no fallback model was used/);
 const text=files.put(bot.id,'text.txt',Buffer.from('text'),true);assert.equal((await tool(connection,()=>[text]).execute('bad',{id:text.id,pages:[1]})).isError,true);
 assert.equal((await tool(connection,()=>[]).execute('foreign',{id:ref.id,pages:[1]})).isError,true);assert.deepEqual(batches,[]);assert.equal(calls,0);
}));

test('OCR concurrency is shared across different bots, without transferring file access',()=>fixture(async({files,service,ref,tool})=>{
 const peer=createBot('Peer'),other=files.put(peer.id,'peer.pdf',Buffer.from('%PDF-1.7\nPeer scan'),true);let active=0,peak=0;
 const connection={model,runtime:{completeSimple:async()=>{active++;peak=Math.max(peak,active);await delay(5);active--;return response('text');}}};
 const tools=[tool(connection),tool(connection,()=>[other],peer)];const results=await Promise.all(tools.map((tool,i)=>tool.execute('ocr',{id:i?other.id:ref.id,pages:[1,2,3,4,5,6,7,8]})));
 assert.ok(results.every(r=>!r.isError));assert.equal(peak,4);assert.deepEqual(readdirSync(service.scratch),[]);
 assert.equal((await tools[0].execute('foreign',{id:other.id,pages:[1]})).isError,true);
}));

test('cancel and shutdown abort active OCR, do not launch queued calls, and clean private page images',()=>fixture(async({service,ref,tool})=>{
 let calls=0;const connection={model,runtime:{completeSimple:async(_model,_context,{signal})=>{
  calls++;return new Promise((_,reject)=>{signal.addEventListener('abort',()=>reject(signal.reason),{once:true});});
 }}};
 const controller=new AbortController(),pending=tool(connection).execute('cancel',{id:ref.id,pages:[1,2,3,4,5,6,7,8]},controller.signal);
 for(let i=0;i<50&&calls<4;i++)await delay(2);assert.equal(calls,4);assert.equal(service.busy,true);controller.abort();const result=await pending;assert.equal(result.isError,true);assert.equal(calls,4);assert.deepEqual(readdirSync(service.scratch),[]);assert.equal(service.busy,false);
 const closing=tool(connection).execute('close',{id:ref.id,pages:[1,2,3,4,5,6,7,8]});for(let i=0;i<50&&calls<8;i++)await delay(2);await service.shutdown();assert.equal((await closing).isError,true);assert.equal(calls,8);assert.deepEqual(readdirSync(service.scratch),[]);
}));

test('malformed render results fail without model calls, and the direct visual render tool still returns images',()=>fixture(async({ref,tool,python,service,bot,files,root})=>{
 let calls=0;python.run=async(args)=>{writeFileSync(args[5],JSON.stringify({files:['../private.png'],totalPages:100}));return {code:0,output:''};};
 const result=await tool({model,runtime:{completeSimple:async()=>{calls++;return response('text');}}}).execute('bad',{id:ref.id,pages:[1]});assert.equal(result.isError,true);assert.equal(calls,0);assert.deepEqual(readdirSync(service.scratch),[]);
 let published=0;const visualMedia={put:async()=>{published++;return {id:'image',name:'Page',mimeType:'image/png'};},trackDraft:()=>{},releaseDraft:()=>{},retain:()=>{}};
 const visual=new Documents(python,files,visualMedia,root);
 python.run=async(args)=>{writeFileSync(path.join(path.dirname(args[5]),'page-1.png'),'image');writeFileSync(args[5],JSON.stringify({files:['page-1.png'],totalPages:1}));return {code:0,output:''};};
 const render=visual.tools(bot,{request:async()=>true},()=>[ref]).find(t=>t.name==='render_pdf_pages');const rendered=await render.execute('render',{id:ref.id,pages:[1]});assert.equal(rendered.isError,undefined);assert.equal(published,1);assert.equal(rendered.content.filter(p=>p.type==='image').length,1);assert.equal(rendered.details.chatImages.length,1);await visual.shutdown();
}));

test('bot guidance keeps native text first, prefers OCR for scanned text and renders only for visual inspection',()=>{
 const prompt=coreSystemPrompt(createBot('Reader'));assert.match(prompt,/Read attachments only as needed/);assert.match(prompt,/use read_attachment first to extract native text unless the user explicitly requests OCR/);assert.match(prompt,/If native text is sufficient, do not OCR unnecessarily/);assert.match(prompt,/use ocr_pdf_pages for scanned text instead of render_pdf_pages/);assert.match(prompt,/using your current model at its lowest Pi-supported thinking level/);assert.match(prompt,/Use render_pdf_pages only/);assert.doesNotMatch(prompt,/default to ocr_pdf_pages for reading/);assert.equal(activityForTool('ocr_pdf_pages',{}),'Transcribing PDF pages…');
});
test('OCR description explicitly distinguishes private transcription from user-visible output',()=>fixture(async({tool})=>{
 const description=tool({model,runtime:{completeSimple:async()=>response('text')}}).description;
 assert.ok(description.includes('Transcription is returned to your context only; the user cannot see it unless you present it or create a downloadable file.'));assert.match(description,/native PDF text is missing\/incomplete or the user explicitly requests OCR/);assert.match(description,/Prefer this over render_pdf_pages/);assert.match(description,/lowest thinking level supported by Pi model metadata/);assert.doesNotMatch(description,/Default reading method/);
}));
