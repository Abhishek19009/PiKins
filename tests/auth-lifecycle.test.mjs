import test from 'node:test';
import assert from 'node:assert/strict';
import { AuthController } from '../dist/main/providers/auth.js';
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
const fixture=()=>{
  const attempts=[],prompts=[],events=[],opened=[];
  const runtime={login(providerId,type,interaction){const finish=deferred();attempts.push({providerId,type,interaction,finish});return finish.promise;}};
  const auth=new AuthController(()=>runtime,{sendPrompt:prompt=>prompts.push(prompt),sendEvent:event=>events.push(event),openExternal:url=>opened.push(url)});
  return {auth,attempts,prompts,events,opened};
};

for(const providers of [['same','same'],['first','second']])test(`a superseded ${providers.join('/')} login cannot reject the new prompt, clear busy, open URLs or publish late events`,async()=>{
  const f=fixture(),first=f.auth.login(providers[0],'api_key','one');
  const old=f.attempts[0],oldPrompt=old.interaction.prompt({type:'secret',message:'First key'});void oldPrompt.catch(()=>{});
  const second=f.auth.login(providers[1],'api_key','two'),current=f.attempts[1];
  const answer=current.interaction.prompt({type:'secret',message:'Second key'});let settled=false;void answer.finally(()=>{settled=true;});
  assert.equal((await first).ok,false);await assert.rejects(oldPrompt,/cancelled/);assert.equal(f.auth.busy,true);
  old.finish.reject(new Error('Late provider failure'));await Promise.resolve();assert.equal(settled,false);
  const count=f.events.length;old.interaction.notify({type:'auth_url',url:'https://example.invalid/stale'});old.interaction.notify({type:'info',message:'Old event'});
  assert.equal(f.events.length,count);assert.deepEqual(f.opened,[]);
  await assert.rejects(old.interaction.prompt({type:'text',message:'Stale prompt'}),/cancelled/);assert.equal(f.prompts.length,2);
  f.auth.cancel('one');assert.equal(f.auth.busy,true);assert.equal(current.interaction.signal.aborted,false);
  f.auth.respond(f.prompts[0].id,'late answer');assert.equal(settled,false);
  f.auth.respond(f.prompts[1].id,'new key');assert.equal(await answer,'new key');current.finish.resolve();assert.deepEqual(await second,{ok:true});
  assert.equal(f.auth.busy,false);assert.equal(f.auth.pending.size,0);
});

test('OpenAI exposes Add key only while other provider OAuth and existing connection status remain intact',async()=>{
  const apiKey={name:'API key',login:async()=>{}},oauth={name:'ChatGPT',loginLabel:'Sign in with ChatGPT',login:async()=>{}};
  const runtime={
    listCredentials:async()=>[{providerId:'openai',type:'api_key'}],
    getProviders:()=>[{id:'openai',name:'OpenAI',auth:{apiKey,oauth}},{id:'other',name:'Other',auth:{apiKey,oauth}}],
    getProviderAuthStatus:()=>({configured:true}),
  };
  const providers=await new AuthController(()=>runtime,{}).providers();
  assert.deepEqual(providers.find(p=>p.id==='openai').methods,[{type:'api_key',name:'API key',canLogin:true}]);
  assert.equal(providers.find(p=>p.id==='openai').configured,true);
  assert.equal(providers.find(p=>p.id==='openai').credentialType,'api_key');
  assert.deepEqual(providers.find(p=>p.id==='other').methods.map(m=>m.type),['oauth','api_key']);
});

test('OpenAI rejects OAuth without starting a flow or cancelling another login, and still accepts API keys',async()=>{
  const f=fixture(),other=f.auth.login('other','oauth','other');
  const result=await f.auth.login('openai','oauth','blocked');
  assert.equal(result.ok,false);assert.match(result.error,/Add key/);assert.equal(f.attempts.length,1);
  assert.equal(f.attempts[0].interaction.signal.aborted,false);
  f.attempts[0].finish.resolve();await other;
  const key=f.auth.login('openai','api_key','key');assert.equal(f.attempts.length,2);
  f.attempts[1].finish.resolve();assert.deepEqual(await key,{ok:true});
});

test('cancel releases pending answers and the login even if a provider ignores abort; late success is not reported',async()=>{
  const f=fixture(),login=f.auth.login('provider','oauth','cancel-me'),attempt=f.attempts[0];
  const prompt=attempt.interaction.prompt({type:'manual_code',message:'Code'});void prompt.catch(()=>{});
  f.auth.cancel('cancel-me');assert.equal(f.auth.busy,false);assert.equal(attempt.interaction.signal.aborted,true);
  await assert.rejects(prompt,/cancelled/);assert.equal((await login).ok,false);attempt.finish.resolve();
  await assert.rejects(attempt.interaction.prompt({type:'text',message:'Late prompt'}),/cancelled/);assert.equal(f.auth.pending.size,0);
});

test('pre-aborted prompt signals publish nothing, and answered/raced steps remove their abort listeners',async()=>{
  const f=fixture(),login=f.auth.login('provider','oauth','steps'),attempt=f.attempts[0],cancelled=new AbortController();cancelled.abort();
  await assert.rejects(attempt.interaction.prompt({type:'manual_code',message:'Already expired',signal:cancelled.signal}),/Prompt cancelled/);assert.equal(f.prompts.length,0);
  const step=new AbortController();let adds=0,removes=0;const add=step.signal.addEventListener.bind(step.signal),remove=step.signal.removeEventListener.bind(step.signal);
  step.signal.addEventListener=(...args)=>{adds++;add(...args);};step.signal.removeEventListener=(...args)=>{removes++;remove(...args);};
  const first=attempt.interaction.prompt({type:'text',message:'First step',signal:step.signal});f.auth.respond(f.prompts.at(-1).id,'code');assert.equal(await first,'code');assert.equal(adds,removes);
  step.abort();assert.equal(f.auth.busy,true);
  const raced=new AbortController(),pending=attempt.interaction.prompt({type:'manual_code',message:'Callback race',signal:raced.signal});void pending.catch(()=>{});raced.abort();await assert.rejects(pending,/Prompt cancelled/);assert.equal(f.auth.busy,true);
  const next=attempt.interaction.prompt({type:'select',message:'Choose',options:[{id:'a',label:'A'},{id:'b',label:'B'}]});f.auth.respond(f.prompts.at(-1).id,'b');assert.equal(await next,'b');
  attempt.finish.resolve();assert.equal((await login).ok,true);assert.equal(f.auth.busy,false);assert.equal(f.auth.pending.size,0);
});

test('finishing one login rejects only its own abandoned steps and clears listeners',async()=>{
  const f=fixture(),login=f.auth.login('provider','oauth','done'),attempt=f.attempts[0];
  const prompt=attempt.interaction.prompt({type:'manual_code',message:'Manual callback fallback'});void prompt.catch(()=>{});
  attempt.finish.resolve();assert.equal((await login).ok,true);await assert.rejects(prompt,/Login finished/);assert.equal(f.auth.pending.size,0);
});
