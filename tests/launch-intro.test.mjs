import test from 'node:test';
import assert from 'node:assert/strict';
import {mountLaunchIntro} from '../dist/renderer/app/launch-intro.js';

function fixture(t,{hidden=false,reduced=false}={}){
  t.mock.timers.enable({apis:['setTimeout']});
  const frames=[],listeners=new Map(),classes=new Set(),app={inert:false};
  let removals=0;
  const host={style:{setProperty(){}},innerHTML:'',isConnected:true,inert:false,classList:{add:value=>classes.add(value)},setAttribute(){},querySelectorAll:()=>[],addEventListener:(type,callback)=>listeners.set(type,callback),remove(){this.isConnected=false;removals++;}};
  const values={document:{hidden,getElementById:()=>host,querySelector:()=>app},sessionStorage:{getItem:()=>null,setItem(){},removeItem(){}},matchMedia:()=>({matches:reduced}),requestAnimationFrame:callback=>frames.push(callback)};
  for(const [key,value] of Object.entries(values)){
    const previous=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{value,configurable:true,writable:true});
    t.after(()=>{if(previous)Object.defineProperty(globalThis,key,previous);else delete globalThis[key];});
  }
  return {host,app,frames,listeners,classes,removals:()=>removals};
}

test('a ready launch screen cannot hang when Windows never delivers animation frames',t=>{
  const {host,app,frames}=fixture(t),intro=mountLaunchIntro();
  assert.equal(app.inert,true);intro.finish();assert.equal(app.inert,false);
  assert.equal(frames.length,1);assert.equal(host.isConnected,true);
  t.mock.timers.tick(251);assert.equal(host.isConnected,false);
  frames.shift()();frames.shift()();assert.equal(host.isConnected,false);
});

test('normal launch keeps its exit transition but does not require a transition event',t=>{
  const {host,frames,classes}=fixture(t),intro=mountLaunchIntro();intro.finish();
  frames.shift()();frames.shift()();assert.equal(classes.has('is-leaving'),true);assert.equal(host.inert,true);
  t.mock.timers.tick(251);assert.equal(host.isConnected,false);
});

test('transition completion removes the launch screen once and cancels its fallback',t=>{
  const {frames,listeners,removals}=fixture(t),intro=mountLaunchIntro();intro.finish();intro.finish();
  frames.shift()();frames.shift()();listeners.get('transitionend')();
  t.mock.timers.tick(1000);assert.equal(removals(),1);
});

for(const [name,settings,animations] of [['hidden',{hidden:true},true],['reduced motion',{reduced:true},true],['animations disabled',{},false]])test(`${name} launch dismisses immediately without scheduling frames`,t=>{
  const {host,app,frames}=fixture(t,settings),intro=mountLaunchIntro();intro.finish(animations);
  assert.equal(host.isConnected,false);assert.equal(app.inert,false);assert.equal(frames.length,0);
});
