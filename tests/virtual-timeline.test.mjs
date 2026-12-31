import test from 'node:test';
import assert from 'node:assert/strict';
import { VirtualTimeline } from '../dist/renderer/chat/virtual-timeline.js';
import { conversationEntries } from '../dist/renderer/chat/conversation.js';
const items=count=>Array.from({length:count},(_,i)=>({key:`row-${i}`,estimate:100}));

test('only viewport plus overscan is rendered, with a hard ordinary-row DOM bound',()=>{
  const timeline=new VirtualTimeline();timeline.set(items(300));const middle=timeline.range(12000,700);
  assert.ok(middle.start>0&&middle.end<300);assert.ok(middle.end-middle.start<=80);assert.equal(middle.top+middle.bottom+(middle.end-middle.start)*100,middle.total);assert.equal(middle.total,30000);
  const latest=timeline.range(29400,600);assert.equal(latest.end,300);assert.equal(latest.bottom,0);
});

test('clamped scroll positions and a hard row cap still include the visible row',()=>{
  const timeline=new VirtualTimeline();timeline.set(items(300));const beyond=timeline.range(1000000,600);assert.equal(beyond.end,300);assert.ok(beyond.start<300);
  timeline.set(items(300).map(item=>({...item,estimate:1})));const tiny=timeline.range(200,10);assert.ok(tiny.start<=200&&tiny.end>200);assert.ok(tiny.end-tiny.start<=80);
});

test('small chats and an active inline editor keep all their bounded-page rows',()=>{
  const timeline=new VirtualTimeline();timeline.set(items(10));assert.equal(timeline.range(0,200).end,10);
  timeline.set(items(150));assert.equal(timeline.range(0,200,true).end,150);
});

test('variable-height measurement updates offsets and an overlapping page keeps only relevant measurements',()=>{
  const timeline=new VirtualTimeline();timeline.set(items(120));assert.ok(timeline.measure('row-10',800));assert.equal(timeline.offset('row-11'),1800);assert.equal(timeline.measure('row-10',800),false);
  for(let i=0;i<120;i++)timeline.measure(`row-${i}`,200);assert.equal(timeline.measured,120);
  timeline.set(items(60).map(({key,estimate},i)=>({key:`row-${i+30}`,estimate})));assert.equal(timeline.measured,60);assert.equal(timeline.offset('row-40'),2000);assert.equal(timeline.measure('row-0',900),false);
  timeline.reset();assert.equal(timeline.measured,0);assert.equal(timeline.total,0);
});

test('stable entry IDs distinguish equal-time replies and survive page shifts and day dividers',()=>{
  const messages=[{role:'user',id:'u1',text:'one',time:1},{role:'assistant',id:'a1',text:'first',time:2},{role:'assistant',id:'a2',text:'second',time:2},{role:'user',id:'u2',text:'two',time:3}];
  const before=conversationEntries('bot',messages),after=conversationEntries('bot',messages.slice(1));
  assert.equal(new Set(before.map(entry=>entry.key)).size,before.length);
  for(const id of ['a1','a2','u2'])assert.equal(before.find(entry=>entry.message?.id===id).key,after.find(entry=>entry.message?.id===id).key);
  assert.equal(before.find(entry=>entry.message?.id==='a1').key,'bot:message:a1');
});
