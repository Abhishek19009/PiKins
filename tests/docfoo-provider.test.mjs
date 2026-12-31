import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { Docfoo } from '../dist/main/docfoo/docfoo.js';
import { Store, createBot, closeStores, profileText, writeProfile, settleProfiles, blockWrites, unblockWrites } from './profile-fixture.mjs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { zstdDecompressSync } from 'node:zlib';
import { docfooConnections } from '../dist/main/docfoo/docfoo-connection.js';

const codexModel=baseUrl=>({provider:'openai-codex',id:'gpt-5.6-luna',name:'GPT Luna fixture',api:'openai-codex-responses',baseUrl,input:['text','image'],reasoning:true,cost:{input:0,output:0,cacheRead:0,cacheWrite:0},contextWindow:272000,maxTokens:128000});
const codexToken=()=>['eyJhbGciOiJub25lIn0',Buffer.from(JSON.stringify({'https://api.openai.com/auth':{chatgpt_account_id:'offline-account'}})).toString('base64url'),'offline-signature'].join('.');
const codexEvents=()=>{
  const item={type:'message',id:'msg_fixture',role:'assistant',status:'completed',content:[{type:'output_text',text:'Codex subscription fixture works.',annotations:[]}]};
  return [
    {type:'response.created',response:{id:'resp_fixture',status:'in_progress',output:[]}},
    {type:'response.output_item.added',output_index:0,item:{...item,content:[]}},
    {type:'response.output_text.delta',output_index:0,content_index:0,delta:item.content[0].text},
    {type:'response.output_item.done',output_index:0,item},
    {type:'response.completed',response:{id:'resp_fixture',status:'completed',output:[item],usage:{input_tokens:1,output_tokens:7,total_tokens:8,input_tokens_details:{cached_tokens:0},output_tokens_details:{reasoning_tokens:0}}}},
  ].map(event=>`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('');
};

test('connecting and disconnecting Codex OAuth updates DocFoo options and readiness',async()=>{
  const root=mkdtempSync(path.join(tmpdir(),'docfoo-codex-options-'));
  try{
    let available=[];
    const runtime={getAvailableSnapshot:()=>available,isUsingOAuth:()=>true,isUsingSubscription:()=>true};
    const bridge=docfooConnections(()=>runtime,root,()=> 'openai-codex/gpt-5.6-luna');
    const store=new Store(root),service=new Docfoo(store,()=>{},async()=>({}),{library:root,directory:path.join(root,'plugin'),connections:bridge});
    await service.defaults();assert.deepEqual(service.snapshot().modelOptions,[]);assert.equal(service.snapshot().answerReady,false);
    available=[codexModel('https://chatgpt.com/backend-api')];await service.defaults();
    assert.equal(service.snapshot().modelOptions[0].key,'openai-codex/gpt-5.6-luna');assert.equal(service.snapshot().answerReady,true);assert.equal(service.snapshot().readerReady,true);
    assert.equal(store.data.docfoo.answerModelKey,'openai-codex/gpt-5.6-luna');assert.equal(store.data.docfoo.readerModelKey,'openai-codex/gpt-5.6-luna');
    available=[];await service.defaults();assert.equal(service.snapshot().answerReady,false);assert.equal(service.snapshot().readerReady,false);
    available=[codexModel('https://chatgpt.com/backend-api')];await service.defaults();assert.equal(service.snapshot().answerReady,true);
    await service.shutdown();
  }finally{await closeStores(root);rmSync(root,{recursive:true,force:true});}
});

test('request-scoped Codex config uses native auth and never writes OAuth tokens',async()=>{
  const root=mkdtempSync(path.join(tmpdir(),'docfoo-codex-config-'));let connection;
  const previous=process.env.PIKINS_DOCFOO_API_KEY,token=codexToken();let observed;
  try{
    const model=codexModel('https://chatgpt.com/backend-api');
    const runtime={getAvailableSnapshot:()=>[model],isUsingOAuth:()=>true,isUsingSubscription:()=>true,getAuth:async()=>({auth:{apiKey:token}})};
    connection=await docfooConnections(()=>runtime,root,()=>null).prepare('openai-codex/gpt-5.6-luna',new AbortController().signal);
    const config=readFileSync(path.join(connection.env.DOCFOO_AGENT_DIR,'models.json'),'utf8');
    assert.equal(JSON.parse(config).providers['openai-codex'].api,'openai-codex-responses');assert.ok(!config.includes(token));
    process.env.PIKINS_DOCFOO_API_KEY=connection.env.PIKINS_DOCFOO_API_KEY;
    const childRuntime=await ModelRuntime.create({modelsPath:path.join(connection.env.DOCFOO_AGENT_DIR,'models.json'),authPath:path.join(root,'no-auth.json'),modelsStorePath:path.join(root,'models-store.json'),allowModelNetwork:false});
    const selected=childRuntime.getModel('openai-codex','gpt-5.6-luna');assert.ok(selected);
    const result=await childRuntime.completeSimple(selected,{messages:[{role:'user',content:'Offline fixture',timestamp:1}]},{transport:'sse',sessionId:'fixture-session',fetch:async(url,options)=>{
      const headers=new Headers(options.headers);observed={url,headers,body:JSON.parse(headers.get('content-encoding')==='zstd'?zstdDecompressSync(options.body).toString():options.body)};
      return new Response(codexEvents(),{headers:{'content-type':'text/event-stream'}});
    }});
    assert.equal(result.stopReason,'stop',result.errorMessage);assert.equal(result.content.find(part=>part.type==='text').text,'Codex subscription fixture works.');
    assert.equal(observed.headers.get('authorization'),`Bearer ${token}`);assert.equal(observed.headers.get('chatgpt-account-id'),'offline-account');assert.equal(observed.headers.get('session-id'),'fixture-session');assert.match(observed.url,/chatgpt\.com\/backend-api\/codex\/responses/);
    assert.equal(observed.body.model,'gpt-5.6-luna');assert.equal(observed.body.store,false);
  }finally{if(previous===undefined)delete process.env.PIKINS_DOCFOO_API_KEY;else process.env.PIKINS_DOCFOO_API_KEY=previous;await connection?.close();await closeStores(root);rmSync(root,{recursive:true,force:true});}
});

test('native Pi OpenCode Go adapter supplies routing headers for image requests', {skip:!process.env.PIKINS_DOCFOO_TEST_AGENT,timeout:45000}, async()=>{
  const root=mkdtempSync(path.join(tmpdir(),'docfoo-provider-regression-'));let connection,child;let observed;
  const server=createServer((request,response)=>{
    let raw='';request.on('data',chunk=>{raw+=chunk;});request.on('end',()=>{
      observed={url:request.url,headers:request.headers,body:JSON.parse(raw)};
      if(!request.headers['x-opencode-session']){response.writeHead(400,{'content-type':'application/json'});response.end(JSON.stringify({type:'MissingSessionID',message:'Request is missing x-opencode-session'}));return;}
      response.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'});
      const item={type:'message',id:'msg_fixture',role:'assistant',status:'completed',content:[{type:'output_text',text:'Native provider scan routing works.',annotations:[]}]};
      for(const event of [
        {type:'response.created',response:{id:'resp_fixture',status:'in_progress',output:[]}},
        {type:'response.output_item.added',output_index:0,item:{...item,content:[]}},
        {type:'response.output_text.delta',output_index:0,content_index:0,delta:item.content[0].text},
        {type:'response.output_item.done',output_index:0,item},
        {type:'response.completed',response:{id:'resp_fixture',status:'completed',output:[item],usage:{input_tokens:1,output_tokens:7,total_tokens:8,input_tokens_details:{cached_tokens:0},output_tokens_details:{reasoning_tokens:0}}}},
      ])response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      response.end();
    });
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try{
    const model={provider:'opencode-go',id:'muse-spark-1.2-contributor',name:'Muse Spark fixture',api:'openai-responses',baseUrl:`http://127.0.0.1:${server.address().port}/v1`,input:['text','image'],reasoning:false,cost:{input:0,output:0,cacheRead:0,cacheWrite:0},contextWindow:10000,maxTokens:1000};
    const runtime={getAvailableSnapshot:()=>[model],isUsingOAuth:()=>false,isUsingSubscription:()=>false,getAuth:async()=>({auth:{apiKey:'fixture-not-a-real-provider-key'}})};
    connection=await docfooConnections(()=>runtime,path.join(root,'connections'),()=>null).prepare('opencode-go/muse-spark-1.2-contributor',new AbortController().signal);
    assert.equal(connection.model,'opencode-go/muse-spark-1.2-contributor');
    child=spawn(process.env.PIKINS_DOCFOO_TEST_AGENT,[],{cwd:root,env:{...process.env,...connection.env,OPENCODE_API_KEY:'wrong-ambient-key'},shell:false,windowsHide:true,stdio:['pipe','pipe','pipe']});
    const received=await new Promise((resolve,reject)=>{
      let buffer='',errors='';const timer=setTimeout(()=>{child.kill();reject(new Error('Native provider fixture timed out.'));},30000);
      child.stderr.on('data',chunk=>{errors=(errors+chunk).slice(-2000);});
      child.on('error',error=>{clearTimeout(timer);reject(error);});
      child.on('close',code=>{clearTimeout(timer);reject(new Error(`Native provider fixture exited ${code}: ${errors}`));});
      child.stdout.on('data',chunk=>{
        buffer+=chunk.toString();let newline;
        while((newline=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,newline);buffer=buffer.slice(newline+1);let frame;try{frame=JSON.parse(line);}catch{continue;}
          if(frame.type==='ready')child.stdin.write(JSON.stringify({type:'complete',requestId:'native-provider-fixture',model:connection.model,prompt:'Read this test page.',image:{mimeType:'image/png',data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jMZkAAAAASUVORK5CYII='},reasoning:'off',maxTokens:128})+'\n');
          if(frame.requestId==='native-provider-fixture'&&(frame.type==='complete_response'||frame.type==='error_response')){clearTimeout(timer);resolve(frame);}
        }
      });
    });
    assert.equal(received.success,true,received.error);assert.match(received.text,/routing works/);
    assert.equal(observed.headers.authorization,'Bearer fixture-not-a-real-provider-key');
    assert.ok(observed.headers['x-opencode-session']);assert.equal(observed.body.model,model.id);
    assert.ok(JSON.stringify(observed.body).includes('data:image/png;base64,'));
  }finally{
    if(child&&child.exitCode===null){const ended=new Promise(resolve=>child.once('close',resolve));child.stdin.end();await ended;}
    await connection?.close();await new Promise(resolve=>server.close(resolve));await closeStores(root);rmSync(root,{recursive:true,force:true});
  }
});
