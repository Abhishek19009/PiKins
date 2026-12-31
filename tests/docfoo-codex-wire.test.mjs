import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {zstdDecompressSync} from 'node:zlib';
import {docfooConnections} from '../dist/main/docfoo/docfoo-connection.js';

test('native DocFoo sidecar uses the Codex subscription transport and account headers',{skip:!process.env.PIKINS_DOCFOO_TEST_AGENT,timeout:45000},async()=>{
  const root=mkdtempSync(path.join(tmpdir(),'docfoo-codex-wire-'));let child,connection,observed;
  const token=['eyJhbGciOiJub25lIn0',Buffer.from(JSON.stringify({'https://api.openai.com/auth':{chatgpt_account_id:'fixture-account'}})).toString('base64url'),'fixture-signature'].join('.');
  const server=createServer((request,response)=>{
    const chunks=[];request.on('data',chunk=>chunks.push(chunk));request.on('end',()=>{
      const raw=Buffer.concat(chunks),body=request.headers['content-encoding']==='zstd'?zstdDecompressSync(raw):raw;
      observed={url:request.url,headers:request.headers,body:JSON.parse(body.toString())};
      response.writeHead(200,{'Content-Type':'text/event-stream'});
      const item={type:'message',id:'msg_fixture',role:'assistant',status:'completed',content:[{type:'output_text',text:'Native Codex works.',annotations:[]}]};
      for(const event of [
        {type:'response.created',response:{id:'resp_fixture',status:'in_progress',output:[]}},
        {type:'response.output_item.added',output_index:0,item:{...item,content:[]}},
        {type:'response.output_text.delta',output_index:0,content_index:0,delta:item.content[0].text},
        {type:'response.output_item.done',output_index:0,item},
        {type:'response.completed',response:{id:'resp_fixture',status:'completed',output:[item],usage:{input_tokens:1,output_tokens:4,total_tokens:5,input_tokens_details:{cached_tokens:0},output_tokens_details:{reasoning_tokens:0}}}},
      ])response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      response.end();
    });
  });
  server.on('upgrade',(_request,socket)=>{socket.on('error',()=>{});socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try{
    const model={provider:'openai-codex',id:'gpt-5.6-luna',name:'Luna fixture',api:'openai-codex-responses',baseUrl:`http://127.0.0.1:${server.address().port}/backend-api`,input:['text','image'],reasoning:true,cost:{input:0,output:0,cacheRead:0,cacheWrite:0},contextWindow:272000,maxTokens:128000};
    const runtime={getAvailableSnapshot:()=>[model],isUsingOAuth:()=>true,isUsingSubscription:()=>true,getAuth:async()=>({auth:{apiKey:token}})};
    connection=await docfooConnections(()=>runtime,root,()=>null).prepare('openai-codex/gpt-5.6-luna',new AbortController().signal);
    child=spawn(process.env.PIKINS_DOCFOO_TEST_AGENT,[],{cwd:root,env:{...process.env,...connection.env},shell:false,windowsHide:true,stdio:['pipe','pipe','pipe']});
    const received=await new Promise((resolve,reject)=>{
      let buffer='';const timer=setTimeout(()=>{child.kill();reject(new Error('Native Codex fixture timed out'));},30000);
      child.once('error',error=>{clearTimeout(timer);reject(error);});child.once('close',code=>{clearTimeout(timer);reject(new Error(`Sidecar exited ${code}`));});
      child.stdout.on('data',chunk=>{buffer+=chunk.toString();let end;while((end=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,end);buffer=buffer.slice(end+1);let frame;try{frame=JSON.parse(line);}catch{continue;}
        if(frame.type==='ready')child.stdin.write(JSON.stringify({type:'complete',requestId:'codex-fixture',model:connection.model,prompt:'Offline Codex fixture',reasoning:'off',maxTokens:128})+'\n');
        if(frame.requestId==='codex-fixture'&&(frame.type==='complete_response'||frame.type==='error_response')){clearTimeout(timer);resolve(frame);}
      }});
    });
    assert.equal(received.success,true,received.error);assert.equal(received.text,'Native Codex works.');
    assert.equal(observed.headers.authorization,`Bearer ${token}`);assert.equal(observed.headers['chatgpt-account-id'],'fixture-account');assert.ok(observed.headers['session-id']);assert.equal(observed.body.store,false);assert.equal(observed.body.model,model.id);assert.equal(observed.url,'/backend-api/codex/responses');
  }finally{
    if(child&&child.exitCode===null){const ended=new Promise(resolve=>child.once('close',resolve));child.stdin.end();await ended;}
    await connection?.close();await new Promise(resolve=>server.close(resolve));rmSync(root,{recursive:true,force:true});
  }
});
