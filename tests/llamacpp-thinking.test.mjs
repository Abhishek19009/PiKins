import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { InMemoryCredentialStore, getSupportedThinkingLevels } from '@earendil-works/pi-ai';
import { llamacppProvider, LLAMACPP_BASE_URL } from '../dist/main/providers/llamacpp.js';
import { docfooConnections } from '../dist/main/docfoo/docfoo-connection.js';
import { AssistantResponses } from '../dist/main/chat/assistant-responses.js';

const id='unsloth/Qwen3.5-4B-GGUF:Q4_K_M';
const template='{% if enable_thinking %}<think>reasoning</think>{% endif %}';
const json=value=>new Response(JSON.stringify(value),{headers:{'content-type':'application/json'}});
const refresh={allowNetwork:true,providers:['llamacpp']};
const until=async predicate=>{for(let i=0;i<200&&!predicate();i++)await new Promise(resolve=>setTimeout(resolve,5));assert.ok(predicate(),'fixture did not reach its expected state');};
const propsFor=(model=id)=>({model_alias:model,chat_template:template,default_generation_settings:{n_ctx:16128}});
const routerFetch=async (url,init)=>{
  assert.equal(init.redirect,'error');assert.equal(new Headers(init.headers).has('authorization'),false);
  if(url===`${LLAMACPP_BASE_URL}/models`)return json({data:[{id,status:{value:'loaded'},meta:{n_ctx_train:262144}}]});
  assert.equal(new URL(url).searchParams.get('model'),id);
  return json(propsFor());
};
async function fixture(work,fetch=routerFetch){
  const root=mkdtempSync(path.join(os.tmpdir(),'llamacpp-thinking-'));
  try{
    const api=await ModelRuntime.create({credentials:new InMemoryCredentialStore(),modelsPath:path.join(root,'models.json'),modelsStorePath:path.join(root,'models-store.json'),allowModelNetwork:false});
    const refreshModels=api.refresh;let registration;
    api.refresh=function(options){registration=refreshModels.call(this,options);return registration;};
    try{api.registerNativeProvider(llamacppProvider({fetch}));await registration;}finally{api.refresh=refreshModels;}
    const result=await api.refresh(refresh);assert.equal(result.errors.size,0);
    const model=api.getModel('llamacpp',id);assert.ok(model,'Fixture model must be discovered before streaming.');
    await work({root,api,model});
  }finally{rmSync(root,{recursive:true,force:true});}
}

test('router discovery reads the loaded model template, including older props without thinking capability flags',()=>fixture(async ({model})=>{
  assert.ok(model);assert.equal(model.reasoning,true);assert.equal(model.compat.thinkingFormat,'qwen-chat-template');
  assert.deepEqual(getSupportedThinkingLevels(model),['off','medium']);assert.equal(model.contextWindow,16128);assert.equal(model.maxTokens,4096);
}));

test('loaded models have independent thinking/context metadata; unloaded models are never probed or activated',async()=>{
  const calls=[],rows=[{id,status:{value:'loaded'}},{id:'plain',status:{value:'loaded'}},{id:'sleeping',status:{value:'sleeping'}},{id:'unloaded',status:{value:'unloaded'}}];
  const provider=llamacppProvider({fetch:async url=>{
    calls.push(url);if(url.endsWith('/models'))return json({data:rows});
    const model=new URL(url).searchParams.get('model');assert.ok([id,'plain'].includes(model));
    return json(model===id?propsFor():{chat_template:'Plain model template',chat_template_caps:{supports_thinking:true},default_generation_settings:{params:{n_ctx:8192}}});
  }});
  await provider.refreshModels({allowNetwork:true,signal:new AbortController().signal,publish:async change=>{change.update();return true;}});
  const models=provider.getModels();assert.equal(models.length,2);assert.equal(models[0].reasoning,true);assert.equal(models[1].reasoning,false);
  assert.equal(models[0].contextWindow,16128);assert.equal(models[1].contextWindow,8192);assert.equal(calls.length,3);
});

test('legacy single-model props remains supported without guessing thinking support from model names',async()=>{
  let plain=0;const provider=llamacppProvider({fetch:async url=>{
    if(url.endsWith('/models'))return json({data:[{id}]});
    if(new URL(url).search)return new Response('',{status:404});
    plain++;return json({chat_template:'No thinking-toggle variable',default_generation_settings:{params:{n_ctx:8192}}});
  }});
  await provider.refreshModels({allowNetwork:true,signal:new AbortController().signal,publish:async change=>{change.update();return true;}});
  assert.equal(plain,1);assert.equal(provider.getModels()[0].reasoning,false);assert.equal(provider.getModels()[0].contextWindow,8192);
});

test('cancelling per-model props discovery discards late metadata without publishing or starting a fallback request',async()=>{
  let release,entered,calls=0,published=false;const gate=new Promise(resolve=>{release=resolve;}),started=new Promise(resolve=>{entered=resolve;});
  const provider=llamacppProvider({fetch:async url=>{
    if(url.endsWith('/models'))return json({data:[{id}]});
    calls++;entered();await gate;return json(propsFor());
  }}),controller=new AbortController();
  const pending=provider.refreshModels({allowNetwork:true,signal:controller.signal,publish:async ()=>{published=true;return true;}});
  await started;controller.abort();release();await assert.rejects(pending,/abort/i);
  assert.equal(published,false);assert.equal(calls,1);assert.equal(provider.getModels().length,0);
});

test('refreshing a changed loaded template does not retain stale thinking controls',async()=>{
  let thinking=true;const provider=llamacppProvider({fetch:async url=>url.endsWith('/models')?json({data:[{id}]}):json({chat_template:thinking?template:'Plain template'})});
  const context={allowNetwork:true,signal:new AbortController().signal,publish:async change=>{change.update();return true;}};
  await provider.refreshModels(context);assert.equal(provider.getModels()[0].reasoning,true);
  thinking=false;await provider.refreshModels(context);assert.equal(provider.getModels()[0].reasoning,false);assert.equal(provider.getModels()[0].compat.thinkingFormat,undefined);
});

for(const reasoning of ['off','medium'])test(`llama.cpp ${reasoning} sends the explicit toggle and streams answer text before completion`,()=>fixture(async ({api,model})=>{
  let observed,finish,completed=false;const text=[],desktop=[],responses=new AssistantResponses(),encoder=new TextEncoder();
  const stream=api.streamSimple(model,{messages:[{role:'user',content:'Offline fixture',timestamp:1}]},{reasoning,maxTokens:128,fetch:async (url,init)=>{
    observed=JSON.parse(init.body);assert.equal(url,`${LLAMACPP_BASE_URL}/chat/completions`);
    assert.equal(new Headers(init.headers).has('authorization'),false);
    assert.equal(observed.chat_template_kwargs.enable_thinking,reasoning!=='off');assert.equal(observed.reasoning_effort,undefined);assert.equal(observed.max_tokens,128);assert.equal(observed.stream,true);
    return new Response(new ReadableStream({start(controller){
      const emit=event=>controller.enqueue(encoder.encode('data: '+JSON.stringify(event)+'\n\n'));
      if(reasoning!=='off')emit({choices:[{index:0,delta:{reasoning_content:'PRIVATE THINKING'},finish_reason:null}]});
      emit({choices:[{index:0,delta:{content:'Live answer '},finish_reason:null}]});
      finish=()=>{emit({choices:[{index:0,delta:{content:'finished.'},finish_reason:null}]});emit({choices:[{index:0,delta:{},finish_reason:'stop'}],usage:{prompt_tokens:5,completion_tokens:4,total_tokens:9}});controller.enqueue(encoder.encode('data: [DONE]\n\n'));controller.close();};
    }}),{headers:{'content-type':'text/event-stream'}});
  }});
  const done=(async()=>{
    for await(const event of stream){
      if(event.type==='text_delta')text.push(event.delta);
      if(event.partial){const response=responses.update('bot',{type:'message_update',message:event.partial,assistantMessageEvent:event});if(response)desktop.push(response.text);}
    }
    return stream.result();
  })().finally(()=>{completed=true;});
  try{
    await until(()=>text.length||completed);assert.equal(completed,false);assert.equal(text.join(''),'Live answer ');assert.equal(desktop.at(-1),'Live answer ');
    finish();finish=undefined;const result=await done;assert.equal(result.stopReason,'stop',result.errorMessage);assert.equal(text.join(''),'Live answer finished.');
    assert.ok(desktop.every(value=>!value.includes('PRIVATE THINKING')));
  }finally{finish?.();await done;}
}));

test('the isolated DocFoo connection preserves the discovered thinking toggle and only exposes Off/Medium',()=>fixture(async ({root,api})=>{
  const bridge=docfooConnections(()=>api,path.join(root,'connections'),()=>null),option=bridge.options().find(model=>model.key===`llamacpp/${id}`);
  assert.deepEqual(option.levels,['off','medium']);assert.equal(option.offWarning,undefined);
  const connection=await bridge.prepare(`llamacpp/${id}`,new AbortController().signal);
  try{
    const config=JSON.parse(readFileSync(path.join(connection.env.DOCFOO_AGENT_DIR,'models.json'),'utf8')),model=config.providers.llamacpp.models[0];
    assert.equal(model.reasoning,true);assert.equal(model.compat.thinkingFormat,'qwen-chat-template');assert.equal(model.thinkingLevelMap.off,'off');assert.equal(model.thinkingLevelMap.medium,'medium');
    assert.equal(model.thinkingLevelMap.low,null);assert.equal(model.maxTokens,4096);assert.equal(config.providers.llamacpp.apiKey,'$PIKINS_DOCFOO_API_KEY');
  }finally{await connection.close();}
}));
