import test from 'node:test';
import assert from 'node:assert/strict';
import { AccountsRefresh } from '../dist/renderer/integrations/composio/accounts-refresh.js';
const account={id:'work',toolkit:'gmail',alias:'Work',displayName:'',status:'INITIATED'};
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
function fixture(load=async()=>[account]) {
  const renders=[],busy=[],errors=[];let reads=0,context='grants-1';
  const refresh=new AccountsRefresh({load:()=>{reads++;return load();},context:()=>context,render:accounts=>renders.push(accounts),busy:value=>busy.push(value),error:message=>errors.push(message)});
  return {refresh,renders,busy,errors,get reads(){return reads;},set context(value){context=value;}};
}

test('there is no initial or periodic fetch: explicit refresh reads once and unchanged accounts keep their cards',async()=>{
  const f=fixture();assert.equal(f.reads,0);await f.refresh.refresh();assert.equal(f.reads,1);assert.equal(f.renders.length,1);
  await f.refresh.refresh();assert.equal(f.reads,2);assert.equal(f.renders.length,1,'Unchanged data must not rebuild the list or reset scroll/focus');
  assert.deepEqual(f.busy,[true,false,true,false]);assert.deepEqual(f.errors,['','']);
});

test('a connection status or grant-context change updates the list',async()=>{
  let status='INITIATED';const f=fixture(async()=>[{...account,status}]);await f.refresh.refresh();
  status='ACTIVE';await f.refresh.refresh();assert.equal(f.renders.length,2);assert.equal(f.renders[1][0].status,'ACTIVE');
  f.context='grants-2';await f.refresh.refresh();assert.equal(f.renders.length,3);
});

test('in-flight changes coalesce into one follow-up and never launch overlapping reads',async()=>{
  const gates=[deferred(),deferred()];let i=0;const f=fixture(()=>gates[i++].promise),first=f.refresh.refresh();
  const second=f.refresh.refresh();f.refresh.refresh();assert.equal(first,second);assert.equal(f.reads,1);
  gates[0].resolve([account]);await new Promise(resolve=>setImmediate(resolve));assert.equal(f.reads,2);
  gates[1].resolve([{...account,status:'ACTIVE'}]);await first;assert.equal(f.reads,2);assert.equal(f.renders.at(-1)[0].status,'ACTIVE');assert.deepEqual(f.busy,[true,false]);
});

test('failed refresh keeps previous cards and remains explicitly retryable',async()=>{
  let failing=false;const f=fixture(async()=>{if(failing)throw new Error('Offline');return [account];});
  await f.refresh.refresh();failing=true;await f.refresh.refresh();assert.equal(f.renders.length,1);assert.equal(f.errors.at(-1),'Offline');
  failing=false;await f.refresh.refresh();assert.equal(f.errors.at(-1),'');assert.equal(f.renders.length,1);
});

test('closing or replacing the pane suppresses stale completions and further reads',async()=>{
  const gate=deferred(),f=fixture(()=>gate.promise),work=f.refresh.refresh();f.refresh.dispose();
  gate.resolve([account]);await work;await f.refresh.refresh();assert.equal(f.reads,1);assert.deepEqual(f.renders,[]);assert.deepEqual(f.errors,[]);
});
