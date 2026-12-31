import test from 'node:test';
import assert from 'node:assert/strict';
import { SmoothReply } from '../dist/renderer/chat/smooth-reply.js';

class MockNode {
  static TEXT_NODE=3;
  parentNode=null;
  childNodes=[];
  get firstChild(){return this.childNodes[0];}
  get lastChild(){return this.childNodes.at(-1);}
  appendChild(node){node.remove();node.parentNode=this;this.childNodes.push(node);return node;}
  append(...nodes){for(const node of nodes)this.appendChild(node);}
  replaceChildren(...nodes){for(const child of [...this.childNodes])child.remove();this.append(...nodes);}
  replaceChild(next,old){const index=this.childNodes.indexOf(old);next.remove();old.parentNode=null;next.parentNode=this;this.childNodes[index]=next;}
  remove(){if(this.parentNode){const children=this.parentNode.childNodes;children.splice(children.indexOf(this),1);this.parentNode=null;}}
  get textContent(){return this.childNodes.map(child=>child.textContent).join('');}
  set textContent(text){this.replaceChildren(...(text?[new MockText(text)]:[]));}
}
class MockText extends MockNode {
  nodeType=3;
  nodeName='#text';
  constructor(text){super();this.nodeValue=text;}
  get textContent(){return this.nodeValue;}
}
class MockElement extends MockNode {
  nodeType=1;
  values=new Map();
  constructor(tag){super();this.tagName=tag.toUpperCase();this.nodeName=this.tagName;}
  get attributes(){return [...this.values].map(([name,value])=>({name,value}));}
  setAttribute(name,value){this.values.set(name,String(value));}
  getAttribute(name){return this.values.get(name)??null;}
  hasAttribute(name){return this.values.has(name);}
  removeAttribute(name){this.values.delete(name);}
  closest(){return null;}
  dataset={};
}
function fixture(work){
  const keys=['document','Node','Element','requestAnimationFrame','cancelAnimationFrame'],saved=keys.map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]);
  const frames=new Map(),rendered=[];let id=0;
  try{
    globalThis.Node=MockNode;globalThis.Element=MockElement;
    globalThis.document={hidden:false,createElement:tag=>new MockElement(tag)};
    globalThis.requestAnimationFrame=callback=>{const key=++id;frames.set(key,callback);return key;};globalThis.cancelAnimationFrame=key=>frames.delete(key);
    const bubble=new MockElement('div'),reply=new SmoothReply(bubble),render=text=>{rendered.push(text);const box=new MockElement('div');box.textContent=text;return box;};
    const paint=()=>{const queued=[...frames];frames.clear();for(const [,callback] of queued)callback(16);};
    work({bubble,reply,render,rendered,paint,frames,get text(){return bubble.firstChild.textContent;}});
    reply.dispose();
  }finally{for(const [key,descriptor] of saved)if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];}
}

test('one renderer frame displays the latest entire snapshot, without a character-rate cap or repeated animation',()=>fixture(f=>{
  for(let i=1;i<=100;i++)f.reply.update('Fast text 😀 '.repeat(i),'streaming',f.render);
  assert.equal(f.frames.size,1);assert.equal(f.rendered.length,0);
  f.paint();assert.equal(f.text,'Fast text 😀 '.repeat(100));assert.equal(f.frames.size,0);assert.equal(f.rendered.length,1);
  const markdown=f.bubble.firstChild.firstChild,textNode=markdown.firstChild;
  f.reply.update('Fast text 😀 '.repeat(101),'streaming',f.render);f.paint();
  assert.equal(f.bubble.firstChild.firstChild,markdown);assert.equal(markdown.firstChild,textNode);assert.equal(f.text,'Fast text 😀 '.repeat(101));
}));

test('completion bypasses and cancels a queued frame, immediately replacing the draft with the whole corrected answer',()=>fixture(f=>{
  f.reply.update('Draft [S1]','streaming',f.render);assert.equal(f.frames.size,1);
  const final='Full answer 😀 '.repeat(1000)+'[book.md:1-2]';
  f.reply.update(final,'done',f.render);
  assert.equal(f.frames.size,0);assert.equal(f.text,final);assert.equal(f.rendered.length,1);assert.equal(f.bubble.getAttribute('aria-busy'),'false');
  f.paint();assert.equal(f.rendered.length,1);
}));

test('hidden windows and interrupted drafts are updated without waiting for animation frames',()=>fixture(f=>{
  document.hidden=true;f.reply.update('Hidden reply 😀','streaming',f.render);assert.equal(f.text,'Hidden reply 😀');assert.equal(f.frames.size,0);
  document.hidden=false;f.reply.update('Stopped partial','streaming',f.render);assert.equal(f.frames.size,1);
  f.reply.update('Stopped partial','stopped',f.render);assert.equal(f.text,'Stopped partial');assert.equal(f.frames.size,0);assert.equal(f.bubble.lastChild.textContent,'Stopped: incomplete answer.');
}));
