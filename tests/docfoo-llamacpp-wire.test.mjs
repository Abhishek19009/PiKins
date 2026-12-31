import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { llamacppProvider, LLAMACPP_BASE_URL } from '../dist/main/providers/llamacpp.js';
import { docfooConnections } from '../dist/main/docfoo/docfoo-connection.js';

for(const reasoning of ['off','medium'])test(`DocFoo release sidecar honors llama.cpp ${reasoning} and forwards answer deltas before completion`,{skip:!process.env.PIKINS_DOCFOO_TEST_AGENT,timeout:45000},async()=>{
  const root=mkdtempSync(path.join(os.tmpdir(),'docfoo-llamacpp-wire-')),id='qwen/fixture:Q4_K_M';
  let child,connection,finish,observed,firstDelta,resolveDelta,rejectDelta,resolveFinal,rejectFinal;
  const deltas=[];
  const first=new Promise((resolve,reject)=>{resolveDelta=resolve;rejectDelta=reject;}),final=new Promise((resolve,reject)=>{resolveFinal=resolve;rejectFinal=reject;});
  void first.catch(()=>{});void final.catch(()=>{});
  const server=createServer((request,response)=>{
    let body='';request.on('data',chunk=>{body+=chunk;});request.on('end',()=>{
      observed={url:request.url,body:JSON.parse(body)};
      response.writeHead(200,{'content-type':'text/event-stream'});
      const emit=delta=>response.write('data: '+JSON.stringify({choices:[{index:0,delta,finish_reason:null}]})+'\n\n');
      if(reasoning!=='off')emit({reasoning_content:'PRIVATE REASONING MUST STAY HIDDEN'});
      emit({content:'Visible answer '});
      finish=()=>{emit({content:'finished.'});response.write('data: '+JSON.stringify({choices:[{index:0,delta:{},finish_reason:'stop'}],usage:{prompt_tokens:5,completion_tokens:4,total_tokens:9}})+'\n\n');response.end('data: [DONE]\n\n');};
    });
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const timeout=setTimeout(()=>{const error=new Error('Offline llama.cpp sidecar stream timed out');rejectDelta(error);rejectFinal(error);child?.kill();},30000);
  try{
    const provider=llamacppProvider({fetch:async url=>{
      if(url===`${LLAMACPP_BASE_URL}/models`)return new Response(JSON.stringify({data:[{id,status:{value:'loaded'}}]}));
      assert.equal(new URL(url).searchParams.get('model'),id);
      return new Response(JSON.stringify({chat_template:'{% if enable_thinking %}<think>{% endif %}',default_generation_settings:{n_ctx:8192}}));
    }});
    await provider.refreshModels({allowNetwork:true,signal:new AbortController().signal,publish:async update=>{update.update();return true;}});
    const model={...provider.getModels()[0],baseUrl:`http://127.0.0.1:${server.address().port}/v1`};
    const runtime={getAvailableSnapshot:()=>[model],isUsingOAuth:()=>false,isUsingSubscription:()=>false,getAuth:async()=>({auth:{apiKey:'llama.cpp'}})};
    connection=await docfooConnections(()=>runtime,path.join(root,'connections'),()=>null).prepare('llamacpp/'+id,new AbortController().signal);
    child=spawn(process.env.PIKINS_DOCFOO_TEST_AGENT,[],{cwd:root,env:{...process.env,...connection.env},shell:false,windowsHide:true,stdio:['pipe','pipe','pipe']});
    let buffer='',errors='';child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
    child.stderr.on('data',chunk=>{errors=(errors+chunk).slice(-2000);});
    const fail=error=>{rejectDelta(error);rejectFinal(error);};child.once('error',fail);child.once('close',code=>fail(new Error(`Sidecar exited ${code}: ${errors}`)));
    child.stdout.on('data',chunk=>{
      buffer+=chunk;let newline;
      while((newline=buffer.indexOf('\n'))>=0){
        const line=buffer.slice(0,newline);buffer=buffer.slice(newline+1);let frame;try{frame=JSON.parse(line);}catch{continue;}
        if(frame.type==='ready')child.stdin.write(JSON.stringify({type:'complete',requestId:'llama-stream',model:connection.model,messages:[{role:'user',content:'Offline synthesis fixture'}],reasoning,stream:true,maxTokens:128})+'\n');
        if(frame.requestId!=='llama-stream')continue;
        if(frame.type==='stream_delta'){deltas.push(frame.text);firstDelta??=frame.text;resolveDelta(frame);}
        if(frame.type==='complete_response'){
          if(!firstDelta)rejectDelta(new Error(frame.error??'Sidecar finished without an answer delta'));
          resolveFinal(frame);
        }
        if(frame.type==='error_response')fail(new Error(frame.error??'Sidecar rejected the request'));
      }
    });
    await first;assert.equal(firstDelta,'Visible answer ');assert.equal(observed.url,'/v1/chat/completions');
    assert.equal(observed.body.chat_template_kwargs.enable_thinking,reasoning!=='off');assert.equal(observed.body.reasoning_effort,undefined);assert.equal(observed.body.max_tokens,128);assert.equal(observed.body.stream,true);
    assert.equal(deltas.join(''),'Visible answer ');
    finish();finish=undefined;const result=await final;
    assert.equal(result.success,true,result.error);assert.equal(result.text,'Visible answer finished.');assert.equal(deltas.join(''),'Visible answer finished.');
    assert.ok(!deltas.join('').includes('PRIVATE REASONING'));
  }finally{
    clearTimeout(timeout);finish?.();
    if(child&&child.exitCode===null){const ended=new Promise(resolve=>child.once('close',resolve));let timer;child.stdin.end();await Promise.race([ended,new Promise(resolve=>{timer=setTimeout(()=>{child.kill();resolve();},2000);})]);clearTimeout(timer);}
    await connection?.close();await new Promise(resolve=>server.close(resolve));rmSync(root,{recursive:true,force:true});
  }
});
