import test from 'node:test';
import assert from 'node:assert/strict';
import { TelegramResponseStream, streamedAnswer } from '../dist/main/integrations/telegram/response-stream.js';
import { TelegramApiError } from '../dist/main/integrations/telegram/api.js';
const response=(text,id='answer',state='streaming')=>({id,text,state,time:1});
function fixture(interval=1000){
  let id=0;const calls=[],messages=new Map(),controller=new AbortController(),errors=[];
  const send=async(method,payload,signal)=>{
    signal?.throwIfAborted();calls.push({method,payload:structuredClone(payload)});
    if(method==='deleteMessage'){messages.delete(payload.message_id);return;}
    const key=payload.message_id??++id;messages.set(key,{...payload,message_id:key});return {message_id:key};
  };
  return {calls,messages,controller,send,errors,stream:new TelegramResponseStream(send,controller.signal,interval,error=>errors.push(error))};
}

test('Telegram coalesces deltas, edits the same live message, and final formatting does not duplicate it',async()=>{
  const f=fixture();try{
    for(let i=1;i<=100;i++)f.stream.update(response('x'.repeat(i)));
    await f.stream.flush();assert.equal(f.calls.length,1);assert.equal(f.calls[0].payload.text,'x'.repeat(100));
    f.stream.update(response('**Finished** answer'));await f.stream.flush();assert.equal(f.calls[1].method,'editMessageText');
    assert.equal(await f.stream.finish('**Finished** answer'),true);
    assert.equal(f.messages.size,1);assert.equal([...f.messages.values()][0].text,'Finished answer');assert.equal([...f.messages.values()][0].entities[0].type,'bold');
    assert.equal(f.calls.filter(call=>call.method==='sendMessage').length,1);
    f.stream.update(response('LATE'));assert.equal([...f.messages.values()][0].text,'Finished answer');
  }finally{f.stream.dispose();}
});

test('large Unicode answers retain all text across slots, and final correction removes surplus drafts',async()=>{
  const f=fixture();try{
    const text='😀 answer '.repeat(1000);f.stream.update(response(text));await f.stream.flush();
    assert.equal([...f.messages.values()].map(message=>message.text).join(''),text);
    assert.ok([...f.messages.values()].every(message=>message.text.length<=3800&&!/[\uD800-\uDBFF]$/.test(message.text)));
    const first=[...f.messages.keys()][0];await f.stream.finish('Short corrected answer.');assert.equal(f.messages.size,1);
    assert.equal(f.messages.get(first).text,'Short corrected answer.');assert.ok(f.calls.some(call=>call.method==='deleteMessage'));
  }finally{f.stream.dispose();}
});

test('tool-round assistant messages remain distinct, with only the last replaced by the completed reply',async()=>{
  const f=fixture();try{
    f.stream.update(response('**Checking** the source','round-1','done'));await f.stream.flush();
    f.stream.update(response('The answer is','round-2'));await f.stream.flush();await f.stream.finish('The answer is 42.');
    assert.deepEqual([...f.messages.values()].map(message=>message.text),['Checking the source','The answer is 42.']);
    assert.equal(f.calls.filter(call=>call.method==='sendMessage').length,2);
  }finally{f.stream.dispose();}
});

test('Stop preserves and labels delivered text, discards buffered tails, and never sends new partial chunks',async()=>{
  const f=fixture();try{
    f.stream.update(response('Already visible'));await f.stream.flush();
    f.stream.update(response('Already visible '+'BUFFERED TAIL '.repeat(1000)));f.controller.abort();
    await f.stream.interrupt('stopped');assert.equal(f.messages.size,1);
    const text=[...f.messages.values()][0].text;assert.match(text,/Already visible\n\nStopped: incomplete answer/);assert.equal(text.includes('BUFFERED'),false);
    assert.equal(f.calls.filter(call=>call.method==='sendMessage').length,1);
  }finally{f.stream.dispose();}
});

test('a fully finalized answer is not relabelled incomplete when later attachment delivery is stopped',async()=>{
  const f=fixture();try{
    f.stream.update(response('Live answer'));await f.stream.flush();await f.stream.finish('Complete answer.');const count=f.calls.length;
    f.controller.abort();await f.stream.interrupt('stopped');assert.equal(f.calls.length,count);assert.equal([...f.messages.values()][0].text,'Complete answer.');
  }finally{f.stream.dispose();}
});

test('network failures are not replayed, do not throw in model observers, and final delivery never duplicates ambiguous sends',async()=>{
  let attempts=0;const errors=[],controller=new AbortController(),stream=new TelegramResponseStream(async()=>{attempts++;throw new Error('Ambiguous network failure');},controller.signal,5,error=>errors.push(error));
  try{
    stream.update(response('Partial'));await assert.rejects(stream.flush(),/Ambiguous/);
    stream.update(response('More'));await assert.rejects(stream.finish('Final'),/Ambiguous/);
    assert.equal(attempts,1);assert.equal(errors.length,1);
  }finally{stream.dispose();}
});

test('a rejected final entity edit falls back to plain text without sending another live reply',async()=>{
  const f=fixture(),calls=[];let id;
  const stream=new TelegramResponseStream(async(method,payload,signal)=>{calls.push({method,payload});if(payload.entities?.length)throw new TelegramApiError(400);const message=await f.send(method,payload,signal);id=message.message_id;return message;},f.controller.signal);
  try{
    stream.update(response('Hello'));await stream.flush();await stream.finish('**Hello**');assert.equal(f.messages.size,1);assert.equal(f.messages.get(id).text,'Hello');
    assert.equal(calls.filter(call=>call.method==='sendMessage').length,1);assert.equal(calls.filter(call=>call.method==='editMessageText').length,2);
  }finally{stream.dispose();f.stream.dispose();}
});

test('streamed DocFoo text uses numbered evidence references, preserves native entities, and never reads figure paths',()=>{
  const parts=streamedAnswer('**Before**\n\n![Diagram](paper/f.png)\n\nAfter ![Again](paper/f.png).',[{path:'paper/f.png'}]);
  const text=parts.map(part=>part.text).join('');assert.ok(text.includes('Before'));assert.ok(text.includes('[Figure 1]'));assert.ok(text.includes('After'));assert.ok(!text.includes('!['));
  assert.equal(parts[0].entities[0].type,'bold');
});
