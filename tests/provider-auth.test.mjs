import test from 'node:test';
import assert from 'node:assert/strict';
import { ProviderAuth } from '../dist/renderer/providers/provider-auth.js';
import { Element, find, withDom } from './fixtures/minimal-dom.mjs';
const deferred=()=>{let resolve;const promise=new Promise(done=>{resolve=done;});return {promise,resolve};};
function fixture(){
  const calls=[],logins=[],notices=[];let body,dispose,connected=0,closed=0;
  const ui=new ProviderAuth({send(name,payload){calls.push({name,payload});if(name==='auth:login'){const pending=deferred();logins.push(pending);return pending.promise;}return Promise.resolve(true);},
    open(_title,create){const previous=dispose;dispose=undefined;previous?.();body=new Element('div');dispose=create(body);},
    close(){const previous=dispose;dispose=undefined;previous?.();body=undefined;closed++;},connected(){connected++;},notify:value=>notices.push(value)});
  return {ui,calls,logins,notices,get body(){return body;},get connected(){return connected;},get closed(){return closed;},dismiss(){const previous=dispose;dispose=undefined;previous?.();body=undefined;}};
}
const button=(body,text)=>find(body,node=>node.tagName==='BUTTON'&&node.textContent===text)[0];

for(const route of ['X','Escape','backdrop','replacement','renderer unload'])test(`${route} abandonment cancels only the visible login, releases local busy and never reopens settings on late success`,()=>withDom(async()=>{
  const f=fixture(),login=f.ui.start('provider','oauth'),id=f.calls[0].payload.loginId;
  assert.equal(f.ui.busy,true);assert.match(f.body.textContent,/Starting/);
  f.ui.prompt({id:'step',loginId:id,kind:'manual_code',message:'Enter code'});
  if(route==='renderer unload')f.ui.dispose();else f.dismiss();
  assert.equal(f.ui.busy,false);assert.deepEqual(f.calls.at(-1),{name:'auth:cancel',payload:{loginId:id}});
  f.ui.prompt({id:'late',loginId:id,kind:'secret',message:'Late secret'});assert.equal(f.body,undefined);
  f.logins[0].resolve({ok:true});await login;assert.equal(f.connected,0);assert.deepEqual(f.notices,[]);
}));

test('submitting text/select steps and replacing prompts preserves login; only explicit abandonment cancels',()=>withDom(async()=>{
  const f=fixture(),login=f.ui.start('provider','oauth'),id=f.calls[0].payload.loginId;
  f.ui.prompt({id:'key',loginId:id,kind:'secret',message:'Key'});const input=find(f.body,node=>node.tagName==='INPUT')[0];assert.equal(input.type,'password');input.value='typed-key';await button(f.body,'Continue').click();
  assert.equal(f.ui.busy,true);assert.equal(f.calls.some(call=>call.name==='auth:cancel'),false);assert.deepEqual(f.calls.at(-1),{name:'auth:answer',payload:{id:'key',value:'typed-key'}});
  f.ui.prompt({id:'choose',loginId:id,kind:'select',message:'Choose account',options:[{id:'work',label:'Work'},{id:'home',label:'Home'}]});await button(f.body,'Work').click();
  assert.equal(f.calls.at(-1).payload.value,'work');assert.equal(f.calls.some(call=>call.name==='auth:cancel'),false);
  f.ui.event({kind:'device_code',loginId:id,userCode:'CODE',verificationUri:'https://example.invalid'});assert.match(f.body.textContent,/CODE/);
  f.ui.event({kind:'login_state',loginId:id,state:'finished'});f.logins[0].resolve({ok:true});await login;
  assert.equal(f.ui.busy,false);assert.equal(f.connected,1);assert.equal(f.body,undefined);assert.equal(f.calls.some(call=>call.name==='auth:cancel'),false);
}));

test('duplicate starts are ignored, different providers replace safely, and stale prompts/events/completion are invisible',()=>withDom(async()=>{
  const f=fixture(),one=f.ui.start('one','api_key'),oldId=f.calls[0].payload.loginId;
  await f.ui.start('one','api_key');assert.equal(f.logins.length,1);
  const two=f.ui.start('two','oauth'),id=f.calls.at(-1).payload.loginId;assert.notEqual(id,oldId);assert.equal(f.logins.length,2);
  f.ui.prompt({id:'old',loginId:oldId,kind:'secret',message:'OLD'});f.ui.event({kind:'progress',loginId:oldId,message:'OLD EVENT'});assert.ok(!f.body.textContent.includes('OLD'));
  f.ui.prompt({id:'current',loginId:id,kind:'text',message:'CURRENT'});f.ui.event({kind:'progress',loginId:id,message:'Do not dismiss input'});assert.match(f.body.textContent,/CURRENT/);assert.match(f.body.textContent,/Do not dismiss input/);
  const input=find(f.body,node=>node.tagName==='INPUT')[0];input.value='Keep typed input';f.ui.event({kind:'device_code',loginId:id,userCode:'VISIBLE_CODE',verificationUri:'https://example.invalid/login'});
  assert.equal(find(f.body,node=>node.tagName==='INPUT')[0],input);assert.equal(input.value,'Keep typed input');assert.match(f.body.textContent,/VISIBLE_CODE/);
  f.logins[0].resolve({ok:true});await one;assert.equal(f.connected,0);assert.equal(f.ui.busy,true);assert.match(f.body.textContent,/CURRENT/);
  button(f.body,'Cancel login').click();assert.equal(f.calls.at(-1).payload.loginId,id);f.logins[1].resolve({ok:false,error:'Login cancelled.'});await two;assert.equal(f.connected,0);assert.deepEqual(f.notices,[]);
}));

test('closing the finished step while model refresh completes neither cancels nor reopens the UI',()=>withDom(async()=>{
  const f=fixture(),login=f.ui.start('provider','oauth'),id=f.calls[0].payload.loginId;
  f.ui.event({kind:'login_state',loginId:id,state:'finished'});f.dismiss();f.logins[0].resolve({ok:true});await login;
  assert.equal(f.calls.some(call=>call.name==='auth:cancel'),false);assert.equal(f.connected,0);assert.equal(f.ui.busy,false);
}));
