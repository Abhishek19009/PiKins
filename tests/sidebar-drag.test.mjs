import test from 'node:test';
import assert from 'node:assert/strict';
import { SidebarDrag } from '../dist/renderer/sidebar/sidebar-drag.js';

class Target {
  listeners = new Map();
  addEventListener(type, callback) { const listeners = this.listeners.get(type) ?? new Set(); listeners.add(callback); this.listeners.set(type, listeners); }
  removeEventListener(type, callback) { this.listeners.get(type)?.delete(callback); }
  emit(type, input = {}) {
    const event = { type, target: this, clientX: 25, clientY: 165, button: 0, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; }, ...input };
    for (const callback of [...(this.listeners.get(type) ?? [])]) callback(event);
    this[`on${type}`]?.(event); return event;
  }
}
class Node extends Target {
  constructor(classes, rect, dataset = {}) {
    super(); this.classes = new Set(classes.split(' ')); this.rect = rect; this.dataset = dataset; this.children = []; this.isConnected = true; this.visible = true; this._scrollTop = 0;
    this.classList = { add: (...names) => names.forEach(name => this.classes.add(name)), remove: (...names) => names.forEach(name => this.classes.delete(name)), contains: name => this.classes.has(name), toggle: (name, force) => { const on = force ?? !this.classes.has(name); if (on) this.classes.add(name); else this.classes.delete(name); return on; } };
  }
  append(...nodes) { for (const node of nodes) { node.parentElement = this; this.children.push(node); } }
  contains(node) { return this === node || this.children.some(child => child.contains(node)); }
  closest(selector) { return this.classes.has(selector.slice(1)) ? this : this.parentElement?.closest(selector) ?? null; }
  all() { return this.children.flatMap(child => [child, ...child.all()]); }
  querySelectorAll(selector) { const names = selector.split(',').map(name => name.trim().slice(1)); return this.all().filter(node => names.some(name => node.classes.has(name))); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  getBoundingClientRect() { let offset = 0; for (let parent = this.parentElement; parent; parent = parent.parentElement) offset += parent.scrollTop; return { ...this.rect, top: this.rect.top-offset, bottom: this.rect.bottom-offset }; }
  getClientRects() { return this.visible ? [this.getBoundingClientRect()] : []; }
  get scrollTop() { return this._scrollTop; }
  set scrollTop(value) { this._scrollTop = Math.max(0, Math.min(value, 60)); }
}
const box = (top, bottom, left = 0, right = 300) => ({ top, bottom, left, right, width: right-left, height: bottom-top });
function transfer(type) { return { types: type ? [type] : [], setData(type, value) { this.types.push(type); this.value = value; }, setDragImage(row, x, y) { this.image = { row, x, y }; } }; }
async function fixture(work) {
  const names = ['window','document','Node','Element','requestAnimationFrame','cancelAnimationFrame'], previous = Object.fromEntries(names.map(name => [name, globalThis[name]])), frames = new Map(); let frameId = 0;
  const window = new Target(), document = new Target(); document.hidden = false;
  Object.assign(globalThis, { window, document, Node, Element: Node, requestAnimationFrame: callback => { frames.set(++frameId, callback); return frameId; }, cancelAnimationFrame: id => frames.delete(id) });
  const list = new Node('bot-list', box(100,600)), first = new Node('bot-collection',box(130,250),{collectionId:'first'}), second = new Node('bot-collection',box(280,390),{collectionId:'second'});
  const a = new Node('bot-row',box(150,190),{botId:'a'}), b = new Node('bot-row',box(190,230),{botId:'b'}), other = new Node('bot-row',box(300,360),{botId:'other'}); first.append(a,b);second.append(other);list.append(first,second);
  const state = { selected:['a','b'],filtered:false,changes:0,moves:[],errors:[] }, actions = { sidebar:()=>({pinned:[],collections:[{id:'first',botIds:['a','b']}]}),filtered:()=>state.filtered,selected:()=>state.selected,changed:()=>state.changes++,move:async(...args)=>{state.moves.push(args);return true;},error:error=>state.errors.push(error) };
  const drag = new SidebarDrag(list,actions);drag.bindRow(a,'a');drag.bindRow(b,'b');
  const tick = () => { const pending=[...frames.entries()];for(const [id,callback] of pending){if(frames.delete(id))callback();} };
  const start = () => { const dataTransfer = transfer();a.emit('pointerdown');a.emit('dragstart',{dataTransfer});return dataTransfer; };
  try { await work({drag,list,a,b,first,second,other,state,actions,frames,window,document,tick,start}); }
  finally { drag.dispose();for(const name of names){if(previous[name]===undefined)delete globalThis[name];else globalThis[name]=previous[name];} }
}

test('pointer press locks the source, snapshots selection and starts without a synchronous repaint',()=>fixture(f=>{
  f.a.emit('pointerdown');assert.equal(f.drag.holding,true);assert.equal(f.drag.active,false);
  f.state.selected.splice(1,1);const dataTransfer=transfer();f.a.emit('dragstart',{dataTransfer});
  assert.equal(f.state.changes,0);assert.equal(f.drag.active,true);assert.equal(f.list.classList.contains('sidebar-dragging'),false);
  assert.equal(dataTransfer.image.row,f.a);f.tick();assert.ok(f.b.classList.contains('bot-dragging'));
  f.list.emit('drop',{target:f.second,dataTransfer,clientY:305});assert.deepEqual(f.state.moves,[[['a','b'],'second','other']]);
  assert.equal(f.drag.holding,false);assert.equal(f.list.classList.contains('sidebar-dragging'),false);assert.equal(f.state.changes,0);
  f.tick();assert.equal(f.state.changes,1);
}));
test('normal pointer release keeps clicks enabled; native pointer cancellation does not end an active drag',()=>fixture(f=>{
  f.a.emit('pointerdown');f.window.emit('pointerup');assert.equal(f.drag.holding,false);assert.equal(f.drag.suppressClick(),false);
  f.tick();f.start();f.window.emit('pointercancel');assert.equal(f.drag.active,true);
  f.window.emit('dragend');assert.equal(f.drag.holding,false);assert.equal(f.drag.suppressClick(),true);
}));
test('Escape, blur, visibility loss and source dragend cancel cleanly without moving bots',()=>fixture(f=>{
  for(const cancel of [()=>f.window.emit('keydown',{key:'Escape'}),()=>f.window.emit('blur'),()=>{f.document.hidden=true;f.document.emit('visibilitychange');},()=>f.window.emit('dragend')]){
    f.document.hidden=false;f.start();f.tick();cancel();assert.equal(f.drag.holding,false);f.tick();assert.equal(f.list.classList.contains('sidebar-dragging'),false);assert.equal(f.frames.size,0);
  }
  assert.deepEqual(f.state.moves,[]);
}));
test('delegated drops handle descendants and sidebar gaps, exclude selected insertion rows, and submit once',()=>fixture(f=>{
  const child=new Node('bot-name',box(305,325));f.other.append(child);const dataTransfer=f.start();f.tick();
  const over=f.list.emit('dragover',{target:child,dataTransfer,clientY:305});assert.equal(over.defaultPrevented,true);assert.equal(dataTransfer.dropEffect,'move');assert.ok(f.other.classList.contains('bot-drop-before'));
  f.list.emit('drop',{target:f.list,dataTransfer,clientY:270});f.list.emit('drop',{target:f.second,dataTransfer});f.window.emit('dragend');
  assert.deepEqual(f.state.moves,[[['a','b'],'second','other']]);
}));
test('external data and filtered/hidden source rows cannot start or move bots',()=>fixture(f=>{
  f.state.filtered=true;f.drag.bindRow(f.a,'a');assert.equal(f.a.draggable,false);
  assert.equal(f.a.emit('dragstart',{dataTransfer:transfer()}).defaultPrevented,true);assert.equal(f.drag.active,false);
  f.state.filtered=false;f.a.visible=false;assert.equal(f.a.emit('dragstart',{dataTransfer:transfer()}).defaultPrevented,true);f.a.visible=true;
  f.start();f.tick();assert.equal(f.list.emit('drop',{target:f.second,dataTransfer:transfer('text/plain')}).defaultPrevented,false);assert.deepEqual(f.state.moves,[]);
}));
test('edge scrolling stops at boundaries and leaving the list; cancelled frames cannot reveal old drags',()=>fixture(f=>{
  const dataTransfer=f.start();f.tick();f.list.emit('dragover',{target:f.second,dataTransfer,clientY:595});
  for(let i=0;i<12;i++)f.tick();assert.equal(f.list.scrollTop,60);assert.equal(f.frames.size,0);
  f.list.emit('dragover',{target:f.second,dataTransfer,clientY:595});f.window.emit('dragover',{target:new Node('outside',box(0,10))});assert.equal(f.frames.size,0);
  f.window.emit('dragend');f.tick();f.start();f.window.emit('blur');f.tick();assert.equal(f.list.classList.contains('sidebar-dragging'),false);
}));
test('failed drag initialization and move rejection release all gesture state and report failures',()=>fixture(async f=>{
  const broken=transfer();broken.setDragImage=()=>{throw new Error('image unavailable');};f.a.emit('pointerdown');const event=f.a.emit('dragstart',{dataTransfer:broken});assert.equal(event.defaultPrevented,true);assert.equal(f.drag.holding,false);f.tick();
  const dataTransfer=f.start();f.actions.move=async()=>{throw new Error('stale destination');};f.list.emit('drop',{target:f.second,dataTransfer,clientY:305});await new Promise(resolve=>setImmediate(resolve));f.tick();
  assert.equal(f.drag.holding,false);assert.deepEqual(f.state.errors.map(error=>error.message),['image unavailable','stale destination']);
}));
test('disposal removes window/list listeners and prevents a late gesture',()=>fixture(f=>{
  f.start();f.drag.dispose();assert.equal(f.frames.size,0);assert.equal(f.a.draggable,false);assert.equal(f.a.ondragstart,null);
  f.window.emit('pointerup');f.list.emit('drop',{target:f.second,dataTransfer:transfer('application/x-pikins-bot')});assert.deepEqual(f.state.moves,[]);
  for(const target of [f.window,f.document,f.list])assert.ok([...target.listeners.values()].every(listeners=>listeners.size===0));
}));
