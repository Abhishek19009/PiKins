import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { docfooConnections } from '../dist/main/docfoo/docfoo-connection.js';

for(const spec of [
  {id:'deepseek-v4.1-flash',compat:{thinkingFormat:'deepseek'},map:{off:null,minimal:null,low:'low',medium:null,high:'high',xhigh:null,max:'max'},expectedThinking:'enabled',expectedEffort:'low'},
  {id:'deepseek-off-capable-fixture',compat:{thinkingFormat:'deepseek'},map:{low:'low'},expectedThinking:'disabled',expectedEffort:undefined},
  {id:'mimo-v2.6-flash',compat:{},map:undefined,expectedThinking:undefined,expectedEffort:undefined},
])test(`native Off request encoding for ${spec.id}`,{skip:!process.env.PIKINS_DOCFOO_TEST_AGENT,timeout:45000},async()=>{
  const root=mkdtempSync(path.join(tmpdir(),'docfoo-reasoning-wire-'));let child,connection,observed;
  const server=createServer((request,response)=>{
    let body='';request.on('data',chunk=>{body+=chunk;});request.on('end',()=>{
      observed={body:JSON.parse(body),session:request.headers['x-opencode-session']};
      response.writeHead(200,{'Content-Type':'text/event-stream'});
      response.write('data: '+JSON.stringify({id:'loopback',object:'chat.completion.chunk',model:spec.id,choices:[{index:0,delta:{role:'assistant',content:'Offline answer.'},finish_reason:null}]})+'\n\n');
      response.write('data: '+JSON.stringify({id:'loopback',object:'chat.completion.chunk',model:spec.id,choices:[{index:0,delta:{},finish_reason:'stop'}],usage:{prompt_tokens:10,completion_tokens:4,total_tokens:14}})+'\n\n');
      response.end('data: [DONE]\n\n');
    });
  });await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try{
    const model={id:spec.id,name:spec.id,provider:'opencode-go',api:'openai-completions',baseUrl:`http://127.0.0.1:${server.address().port}/v1`,reasoning:true,thinkingLevelMap:spec.map,input:['text'],cost:{input:0,output:0,cacheRead:0,cacheWrite:0},contextWindow:10000,maxTokens:1000,compat:{supportsStore:false,supportsDeveloperRole:false,maxTokensField:'max_tokens',...spec.compat}};
    const runtime={getAvailableSnapshot:()=>[model],isUsingOAuth:()=>false,isUsingSubscription:()=>false,getAuth:async()=>({auth:{apiKey:'offline-fixture-key'}})};
    connection=await docfooConnections(()=>runtime,path.join(root,'connections'),()=>null).prepare('opencode-go/'+spec.id,new AbortController().signal);
    child=spawn(process.env.PIKINS_DOCFOO_TEST_AGENT,[],{cwd:root,env:{...process.env,...connection.env},shell:false,windowsHide:true,stdio:['pipe','pipe','pipe']});
    const received=await new Promise((resolve,reject)=>{
      let buffer='',errors='';const timer=setTimeout(()=>{child.kill();reject(new Error('Offline reasoning wire fixture timed out'));},30000);
      child.stderr.on('data',chunk=>{errors=(errors+chunk).slice(-2000);});child.once('error',error=>{clearTimeout(timer);reject(error);});child.once('close',code=>{clearTimeout(timer);reject(new Error(`Sidecar exited ${code}: ${errors}`));});
      child.stdout.on('data',chunk=>{buffer+=chunk.toString();let end;while((end=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,end);buffer=buffer.slice(end+1);let frame;try{frame=JSON.parse(line);}catch{continue;}
        if(frame.type==='ready')child.stdin.write(JSON.stringify({type:'complete',requestId:'off-test',model:connection.model,messages:[{role:'user',content:'Write an offline test answer.'}],reasoning:'off',stream:true,maxTokens:128})+'\n');
        if(frame.type==='complete_response'&&frame.requestId==='off-test'){clearTimeout(timer);resolve(frame);}
      }});
    });
    assert.equal(received.success,true,received.error);assert.equal(received.text,'Offline answer.');assert.ok(observed.session);
    assert.equal(observed.body.thinking?.type,spec.expectedThinking);assert.equal(observed.body.reasoning_effort,spec.expectedEffort);
  }finally{
    if(child&&child.exitCode===null){const ended=new Promise(resolve=>child.once('close',resolve));child.stdin.end();await ended;}
    await connection?.close();await new Promise(resolve=>server.close(resolve));rmSync(root,{recursive:true,force:true});
  }
});
