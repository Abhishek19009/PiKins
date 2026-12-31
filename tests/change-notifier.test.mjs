import test from 'node:test';
import assert from 'node:assert/strict';
import { ChangeNotifier, STATUS_UPDATE_MS, RESPONSE_UPDATE_MS } from '../dist/main/ipc/change-notifier.js';

function fixture(){
  let now=0,id=0,published=0;const pending=new Map();
  const notifier=new ChangeNotifier(()=>published++,{now:()=>now,set:(callback,delay)=>{const key=++id;pending.set(key,{callback,at:now+delay});return key;},clear:key=>pending.delete(key)});
  const advance=milliseconds=>{
    const until=now+milliseconds;
    while(true){const next=[...pending].filter(([,entry])=>entry.at<=until).sort((a,b)=>a[1].at-b[1].at)[0];if(!next)break;now=next[1].at;pending.delete(next[0]);next[1].callback();}
    now=until;
  };
  return {notifier,advance,get published(){return published;},get queued(){return pending.size;}};
}

test('live text preempts a slower pending status publication',()=>{
  const f=fixture();f.notifier.request();f.advance(5);f.notifier.request(RESPONSE_UPDATE_MS);
  f.advance(RESPONSE_UPDATE_MS-1);assert.equal(f.published,0);f.advance(1);assert.equal(f.published,1);assert.equal(f.queued,0);
  f.advance(STATUS_UPDATE_MS);assert.equal(f.published,1);
});

test('continuous tokens do not postpone or multiply an already scheduled display frame',()=>{
  const f=fixture();f.notifier.request(RESPONSE_UPDATE_MS);
  for(let i=0;i<RESPONSE_UPDATE_MS;i++){f.notifier.request(RESPONSE_UPDATE_MS);f.notifier.request();assert.equal(f.queued,1);f.advance(1);}
  assert.equal(f.published,1);
});

test('completion requests publish without waiting for a pending response/status frame',()=>{
  const f=fixture();f.notifier.request(RESPONSE_UPDATE_MS);f.advance(3);f.notifier.request(0);
  f.advance(0);assert.equal(f.published,1);assert.equal(f.queued,0);f.advance(STATUS_UPDATE_MS);assert.equal(f.published,1);
});

test('notification requests never await or rate-limit a fast producer',()=>{
  const f=fixture();let generated=0;
  for(let i=0;i<10000;i++){generated++;assert.equal(f.notifier.request(RESPONSE_UPDATE_MS),undefined);}
  assert.equal(generated,10000);assert.equal(f.published,0);assert.equal(f.queued,1);
  f.notifier.request(0);f.advance(0);assert.equal(f.published,1);
});

test('backup/shutdown cancellation discards pending publications and permits a later restart',()=>{
  const f=fixture();f.notifier.request(RESPONSE_UPDATE_MS);f.notifier.cancel();f.advance(STATUS_UPDATE_MS);assert.equal(f.published,0);
  f.notifier.request();f.advance(STATUS_UPDATE_MS);assert.equal(f.published,1);
});
