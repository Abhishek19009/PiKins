import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TelegramActivity } from '../dist/main/integrations/telegram/activity.js';
import { TelegramApiError } from '../dist/main/integrations/telegram/api.js';

const settle=async()=>{await Promise.resolve();await Promise.resolve();};
function fixture(call){
  let time=0,action='typing';const calls=[],controller=new AbortController();
  const api={async call(method,payload,signal){calls.push({method,payload,signal});return call?call(method,payload,signal):true;}};
  const activity=new TelegramActivity(api,42,()=>action,controller.signal,()=>time);
  return {activity,calls,controller,setAction:value=>{action=value;},advance:ms=>{time+=ms;}};
}

test('native activity refreshes before expiry and never creates status text bubbles',async()=>{
  const f=fixture();try{
    f.activity.start();await settle();assert.deepEqual(f.calls.map(c=>[c.method,c.payload]),[['sendChatAction',{chat_id:42,action:'typing'}]]);
    f.advance(3999);await f.activity.refresh();assert.equal(f.calls.length,1);
    f.advance(1);await f.activity.refresh();assert.equal(f.calls.length,2);
    f.setAction('upload_document');await f.activity.refresh();assert.equal(f.calls.at(-1).payload.action,'upload_document');
  }finally{f.activity.stop();}
});
test('waiting for input suppresses native actions, resuming restores them, and Stop aborts in-flight action',async()=>{
  const f=fixture();try{
    await f.activity.refresh();f.setAction(undefined);f.advance(8000);await f.activity.refresh();assert.equal(f.calls.length,1);
    f.setAction('typing');await f.activity.refresh();assert.equal(f.calls.length,2);
    const signal=f.calls.at(-1).signal;f.controller.abort();assert.equal(signal.aborted,true);f.advance(8000);await f.activity.refresh();assert.equal(f.calls.length,2);
  }finally{f.activity.stop();}
});
test('rate-limited indicators respect cooldown without immediate retries or text fallbacks',async()=>{
  let fail=true;const f=fixture(()=>{if(fail){fail=false;throw new TelegramApiError(429,8);}return true;});try{
    await f.activity.refresh();f.advance(4000);f.setAction('upload_document');await f.activity.refresh();assert.equal(f.calls.length,1);
    f.advance(4000);await f.activity.refresh();assert.equal(f.calls.length,2);assert.ok(f.calls.every(c=>c.method==='sendChatAction'));
  }finally{f.activity.stop();}
});
test('a hanging indicator does not stack requests and its abort never delays task cleanup',async()=>{
  const f=fixture((_method,_payload,signal)=>new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(new Error('stopped')),{once:true})));try{
    f.activity.start();f.advance(10000);await f.activity.refresh();assert.equal(f.calls.length,1);
    f.activity.stop();await settle();assert.equal(f.calls[0].signal.aborted,true);await f.activity.refresh();assert.equal(f.calls.length,1);
  }finally{f.activity.stop();}
});
test('revoked-token actions stop quietly instead of repeatedly probing or notifying the chat',async()=>{
  const f=fixture(()=>{throw new TelegramApiError(401);});try{await f.activity.refresh();f.advance(30000);await f.activity.refresh();assert.equal(f.calls.length,1);}finally{f.activity.stop();}
});
