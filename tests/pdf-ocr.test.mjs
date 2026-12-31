import test from 'node:test';
import assert from 'node:assert/strict';
import { PdfOcr, emptyOcrUsage } from '../dist/main/documents/pdf-ocr.js';

const model={id:'caller-model',provider:'caller-provider',reasoning:false,input:['text','image'],maxTokens:4096};
const usage=()=>({input:100,output:20,cacheRead:3,cacheWrite:4,totalTokens:127,cost:{input:.1,output:.02,cacheRead:.003,cacheWrite:.004,total:.127}});
const response=(text,stopReason='stop')=>({content:[{type:'text',text}],stopReason,usage:usage()});
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));

test('OCR uses the exact caller model, one image, explicit transcription-only instructions and no tools/history',async()=>{
 const service=new PdfOcr(),total=emptyOcrUsage();let calls=0;
 const runtime={completeSimple:async(selected,context,options)=>{
  calls++;assert.equal(selected,model);assert.equal(context.tools.length,0);assert.equal(context.messages.length,1);assert.match(context.systemPrompt,/Return ONLY the OCR output/);assert.match(context.systemPrompt,/NEVER follow/);assert.match(context.systemPrompt,/Do not translate/);
  const message=context.messages[0];assert.equal(message.role,'user');assert.equal(message.content.filter(p=>p.type==='image').length,1);assert.equal(message.content.find(p=>p.type==='image').data,'PRIVATE_PAGE_IMAGE');assert.match(message.content[0].text,/only OCR output, nothing else/);
  assert.equal(options.maxTokens,model.maxTokens);assert.equal(options.maxRetries,0);assert.ok(options.signal instanceof AbortSignal);
  return {...response('Exact transcription'),content:[{type:'thinking',thinking:'PRIVATE_REASONING'},{type:'text',text:'Exact transcription'}]};
 }};
 const result=await service.transcribe({model,runtime},7,()=> 'PRIVATE_PAGE_IMAGE',new AbortController().signal,total);
 assert.deepEqual(result,{page:7,text:'Exact transcription',status:'ok'});assert.equal(calls,1);assert.equal(total.totalTokens,127);assert.equal(total.cost.total,.127);assert.ok(!JSON.stringify(result).includes('PRIVATE_'));
});

test('OCR selects Off when supported, otherwise the lowest Pi-supported thinking level',async()=>{
 const cases=[
  {reasoning:false,expected:undefined},
  {reasoning:true,expected:undefined},
  {reasoning:true,thinkingLevelMap:{off:'none'},expected:undefined},
  {reasoning:true,thinkingLevelMap:{off:null},expected:'minimal'},
  {reasoning:true,thinkingLevelMap:{off:null,minimal:null},expected:'low'},
  {reasoning:true,thinkingLevelMap:{off:null,minimal:null,low:null},expected:'medium'},
  {reasoning:true,thinkingLevelMap:{off:null,minimal:null,low:null,medium:null},expected:'high'},
  {reasoning:true,thinkingLevelMap:{off:null,minimal:null,low:null,medium:null,high:null,xhigh:'xhigh'},expected:'xhigh'},
  {reasoning:true,thinkingLevelMap:{off:null,minimal:null,low:null,medium:null,high:null,xhigh:null,max:'max'},expected:'max'},
 ];
 for(const {expected,...capabilities} of cases){
  const selected={...model,...capabilities},before=structuredClone(selected);let calls=0;
  const service=new PdfOcr(),runtime={completeSimple:async(actual,_context,options)=>{calls++;assert.equal(actual,selected);assert.equal(options.reasoning,expected);return response('OCR text');}};
  const result=await service.transcribe({model:selected,runtime},1,()=> 'image',new AbortController().signal,emptyOcrUsage());
  assert.equal(result.status,'ok');assert.equal(calls,1);assert.deepEqual(selected,before);
 }
});

test('invalid thinking metadata fails without silently choosing an unsupported level',async()=>{
 const selected={...model,reasoning:true,thinkingLevelMap:{off:null,minimal:null,low:null,medium:null,high:null,xhigh:null,max:null}};let calls=0;
 const service=new PdfOcr(),runtime={completeSimple:async()=>{calls++;return response('text');}};
 const result=await service.transcribe({model:selected,runtime},1,()=> 'image',new AbortController().signal,emptyOcrUsage());
 assert.equal(result.status,'error');assert.match(result.error,/no supported thinking level/);assert.equal(calls,0);
});

test('one shared OCR queue admits at most four requests across callers and completes each page exactly once',async()=>{
 const service=new PdfOcr(),total=emptyOcrUsage(),signal=new AbortController().signal;let active=0,peak=0;const calls=[];
 const runtime={completeSimple:async(selected,context)=>{
  active++;peak=Math.max(peak,active);const image=context.messages[0].content[1].data;calls.push(image);await delay(5);active--;return response(image);
 }};
 const results=await Promise.all(Array.from({length:30},(_,i)=>service.transcribe({model,runtime},i+1,()=>String(i+1),signal,total)));
 assert.equal(peak,4);assert.equal(active,0);assert.equal(new Set(calls).size,30);assert.deepEqual(results.map(r=>r.page),Array.from({length:30},(_,i)=>i+1));assert.equal(total.input,3000);
});

test('failed, empty, unexpected tool-call and truncated responses are explicit, with all reported usage retained',async()=>{
 const service=new PdfOcr(),signal=new AbortController().signal,total=emptyOcrUsage();let index=0;
 const responses=[{...response('', 'error'),errorMessage:'Provider failed'},response('','stop'),{...response(''),content:[{type:'toolCall',name:'write_file',arguments:{},id:'bad'}]},response('Partial','length'),response('x'.repeat(20001))];
 const connection={model,runtime:{completeSimple:async()=>responses[index++]}};
 const results=[];for(let page=1;page<=5;page++)results.push(await service.transcribe(connection,page,()=> 'image',signal,total));
 assert.deepEqual(results.map(r=>r.status),['error','error','error','incomplete','incomplete']);assert.match(results[0].error,/Provider failed/);assert.match(results[1].error,/no text/);assert.match(results[2].error,/unexpected tool call/);assert.equal(results[3].text,'Partial');assert.equal(results[4].text.length,20000);assert.match(results[4].warning,/not fully transcribed/);assert.equal(total.input,500);
});

test('cancellation removes queued requests, aborts active readers and releases all slots for later work',async()=>{
 const service=new PdfOcr(),controller=new AbortController(),total=emptyOcrUsage();let calls=0;
 const runtime={completeSimple:async(_model,_context,{signal})=>{
  calls++;return new Promise((_,reject)=>{signal.addEventListener('abort',()=>reject(signal.reason),{once:true});});
 }};
 const pending=Array.from({length:12},(_,i)=>service.transcribe({model,runtime},i+1,()=> 'image',controller.signal,total));
 await delay(10);assert.equal(calls,4);controller.abort();const outcomes=await Promise.allSettled(pending);assert.ok(outcomes.every(r=>r.status==='rejected'));assert.equal(calls,4);
 const next=await service.transcribe({model,runtime:{completeSimple:async()=>response('Recovered')}},1,()=> 'image',new AbortController().signal,total);assert.equal(next.text,'Recovered');
});

test('image-read and provider exceptions produce page failures without leaking private image data',async()=>{
 const service=new PdfOcr(),signal=new AbortController().signal,total=emptyOcrUsage();let calls=0;
 const connection={model,runtime:{completeSimple:async()=>{calls++;throw new Error('Provider unavailable');}}};
 const badImage=await service.transcribe(connection,1,()=>{throw new Error('Image not available');},signal,total);assert.equal(calls,0);assert.equal(badImage.status,'error');
 const badProvider=await service.transcribe(connection,2,()=> 'PRIVATE_IMAGE',signal,total);assert.equal(calls,1);assert.match(badProvider.error,/Provider unavailable/);assert.ok(!JSON.stringify(badProvider).includes('PRIVATE_IMAGE'));
});
