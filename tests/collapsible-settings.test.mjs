import test from 'node:test';
import assert from 'node:assert/strict';
import { collapseSettingsSections } from '../dist/renderer/settings/collapsible-sections.js';
import { Element, withDom } from './fixtures/minimal-dom.mjs';

class SettingsElement extends Element {
  constructor(tag) { super(tag); this.open=false; this.classes=new Set(); this.classList={add:name=>this.classes.add(name)}; }
  get childNodes() { return this.children; }
  append(...nodes) {
    for(const child of nodes) {
      if(child.parent)child.parent.children=child.parent.children.filter(item=>item!==child);
      child.parent=this;this.children.push(child);
    }
  }
  querySelector(selector) { assert.equal(selector,':scope > h3');return this.children.find(child=>child.tagName==='H3')??null; }
}
const withSettingsDom=work=>withDom(()=>{
  const saved=Object.getOwnPropertyDescriptor(globalThis,'HTMLElement');
  document.createElement=tag=>new SettingsElement(tag);globalThis.HTMLElement=SettingsElement;
  try{return work();}finally{if(saved)Object.defineProperty(globalThis,'HTMLElement',saved);else delete globalThis.HTMLElement;}
});
function fixture() {
  const host=new SettingsElement('section'),search=new SettingsElement('div'),cards=[];
  for(const title of ['Appearance','Append to system prompt','Telegram','Update']) {
    const section=new SettingsElement('section'),heading=new SettingsElement('h3'),input=new SettingsElement('textarea');
    heading.textContent=title;input.value='Unsaved draft';input.onclick=()=>title;section.append(heading,input);cards.push({section,heading,input});
  }
  host.append(search,...cards.map(card=>card.section));return {host,cards,search};
}

test('every General section is collapsed by default and retains its heading, controls and handlers',()=>withSettingsDom(()=>{
  const {host,cards,search}=fixture(),result=collapseSettingsSections(host);
  assert.deepEqual(result.items,cards.map(card=>card.section));assert.equal(host.children[0],search);
  for(const {section,heading,input} of cards) {
    const disclosure=section.children[0],[summary,content]=disclosure.children;
    assert.equal(section.classes.has('settings-collapsible'),true);assert.equal(disclosure.tagName,'DETAILS');assert.equal(disclosure.open,false);
    assert.equal(summary.tagName,'SUMMARY');assert.deepEqual(summary.children,[heading]);assert.deepEqual(content.children,[input]);
    assert.equal(input.value,'Unsaved draft');assert.equal(input.onclick(),heading.textContent);
  }
}));

test('search reveals matching forms then restores each pre-search open state without discarding drafts',()=>withSettingsDom(()=>{
  const {host,cards}=fixture(),result=collapseSettingsSections(host);
  cards[0].section.children[0].open=true;
  for(const {section} of cards)result.filter(section,section===cards[2].section,'telegram');
  assert.deepEqual(cards.map(c=>c.section.children[0].open),[false,false,true,false]);
  for(const {section} of cards)result.filter(section,section===cards[1].section,'prompt');
  assert.deepEqual(cards.map(c=>c.section.children[0].open),[false,true,false,false]);
  for(const {section} of cards)result.filter(section,true,'');
  assert.deepEqual(cards.map(c=>c.section.children[0].open),[true,false,false,false]);
  assert.equal(cards[1].input.value,'Unsaved draft');
}));

test('a newly added General section without a heading is rejected instead of silently remaining expanded',()=>withSettingsDom(()=>{
  const host=new SettingsElement('div');host.append(new SettingsElement('section'));
  assert.throws(()=>collapseSettingsSections(host),/needs a heading/);
}));
