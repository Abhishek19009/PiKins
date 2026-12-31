import test from 'node:test';
import assert from 'node:assert/strict';
import { PanelSearch, matchesPanelSearch, panelSearchText } from '../dist/renderer/components/panel-search.js';
import { Element, find, withDom } from './fixtures/minimal-dom.mjs';

class SearchElement extends Element {
  constructor(tag) {
    super(tag); this.classes = new Set(); this.listeners = new Map();
    this.classList = { toggle: (name, on) => on ? this.classes.add(name) : this.classes.delete(name), contains: name => this.classes.has(name) };
  }
  append(...nodes) { super.append(...nodes); for (const child of nodes) if (typeof child !== 'string') child.parent = this; }
  addEventListener(name, listener) { this.listeners.set(name, listener); }
  cloneNode() {
    const copy = new SearchElement(this.tagName); copy.ownText = this.ownText; copy.attributes = new Map(this.attributes);
    copy.append(...this.children.map(child => typeof child === 'string' ? child : child.cloneNode(true))); return copy;
  }
  querySelectorAll(selector) {
    assert.equal(selector, 'input,textarea,[role="status"],[role="alert"]');
    return find(this, item => item !== this && (['INPUT', 'TEXTAREA'].includes(item.tagName) || ['status', 'alert'].includes(item.getAttribute('role'))));
  }
  remove() { this.parent.children = this.parent.children.filter(child => child !== this); }
}
const withSearchDom = work => withDom(() => { document.createElement = tag => new SearchElement(tag); return work(); });
const card = (text, tag = 'section') => { const item = new SearchElement(tag); item.textContent = text; return item; };
const search = () => new PanelSearch({ id: 'settings-search', label: 'Search settings', placeholder: 'Search settings…', controls: 'settings-panel', unit: 'settings cards', emptyMessage: 'No matching settings.' });
const visible = items => items.filter(item => !item.classList.contains('panel-search-hidden'));
const status = filter => find(filter.element, item => item.getAttribute('role') === 'status')[0];
const clear = filter => find(filter.element, item => item.tagName === 'BUTTON')[0];
const query = (filter, value) => { filter.input.value = value; filter.input.oninput(); };

test('panel matching ignores case and extra whitespace and accepts multiple terms in any order', () => {
  assert.equal(matchesPanelSearch('Resource use Browser inactivity (minutes)', '  INACTIVITY   browser  '), true);
  assert.equal(matchesPanelSearch('Theme Dark Light Excalidraw', 'dark theme'), true);
  assert.equal(matchesPanelSearch('Resource use', 'resource sleep'), false);
  assert.equal(matchesPanelSearch('Anything', '   '), true);
  assert.equal(matchesPanelSearch('Provider (local)', '[local]'), false, 'Query punctuation is literal, never a regular expression');
});

test('searchable copy includes headings, labels and select choices, but excludes secrets, drafts and statuses', () => withSearchDom(() => {
  const item = card(''); item.setAttribute('aria-label', 'Appearance');
  const label = card('Theme', 'label'), select = card('Dark Light Excalidraw', 'select'), input = card('credential-secret', 'input'), draft = card('private-draft', 'textarea'), transient = card('temporary-status', 'p'), alert = card('temporary-error', 'p');
  transient.setAttribute('role', 'status'); alert.setAttribute('role', 'alert'); label.append(select); item.append(label, input, draft, transient, alert);
  const text = panelSearchText(item);
  for (const value of ['Appearance', 'Theme', 'Dark', 'Excalidraw']) assert.ok(text.includes(value));
  for (const value of ['credential-secret', 'private-draft', 'temporary-status', 'temporary-error']) assert.ok(!text.includes(value));
  assert.equal(item.children.length, 5, 'Extraction must not mutate the real form');
}));

test('filtering preserves cards, drafts, handlers and pre-existing hidden state; clearing restores only search visibility', () => withSearchDom(() => {
  const filter = search(), appearance = card('Appearance Theme'), resources = card('Resource use Browser inactivity'), items = [appearance, resources];
  const draft = card('', 'textarea'); draft.value = 'Unsaved notes'; appearance.append(draft); appearance.hidden = true; resources.onclick = () => 'still wired';
  filter.refresh(items); query(filter, 'BROWSER inactivity');
  assert.deepEqual(visible(items), [resources]); assert.equal(status(filter).textContent, '1 of 2 settings cards');
  query(filter, 'no-such-setting'); assert.deepEqual(visible(items), []); assert.equal(status(filter).textContent, 'No matching settings.');
  clear(filter).click(); assert.deepEqual(visible(items), items); assert.equal(filter.input.value, ''); assert.equal(status(filter).textContent, '');
  assert.equal(document.activeElement, filter.input); assert.equal(clear(filter).hidden, true);
  assert.equal(appearance.hidden, true); assert.equal(appearance.children[0], draft); assert.equal(draft.value, 'Unsaved notes'); assert.equal(resources.onclick(), 'still wired');
}));

test('queries typed before async provider loading and list refresh remain applied to incoming rows', () => withSearchDom(() => {
  const filter = new PanelSearch({ id: 'providers-search', label: 'Search model providers', placeholder: 'Search providers…', controls: 'providers', unit: 'model providers', emptyMessage: 'No matching providers.', text: row => `${row.dataset.providerId} ${row.textContent}` });
  query(filter, 'inferx'); assert.equal(status(filter).textContent, '');
  const inferx = card('InferX', 'div'), local = card('Local server', 'div'); inferx.dataset.providerId = 'inferx'; local.dataset.providerId = 'llamacpp';
  filter.refresh([inferx, local]); assert.deepEqual(visible([inferx, local]), [inferx]); assert.equal(status(filter).textContent, '1 of 2 model providers');
  query(filter, 'LLAMACPP'); assert.deepEqual(visible([inferx, local]), [local]);
  const replacement = card('Local refreshed model', 'div'); replacement.dataset.providerId = 'llamacpp'; filter.refresh([inferx, replacement]); assert.deepEqual(visible([inferx, replacement]), [replacement]);
  filter.refresh([]); assert.equal(status(filter).textContent, 'No matching providers.');
  filter.input.value = ''; filter.input.listeners.get('search')(); assert.equal(status(filter).textContent, '');
}));

test('filter callbacks reveal collapsed sections on searches and also run when cleared or refreshed',()=>withSearchDom(()=>{
  const calls=[],filter=new PanelSearch({id:'general',label:'General',placeholder:'Search',controls:'panel',unit:'sections',emptyMessage:'None',filtered:(...args)=>calls.push(args)}),item=card('Telegram');
  filter.refresh([item]);query(filter,'telegram');query(filter,'missing');clear(filter).click();
  assert.deepEqual(calls,[[item,true,''],[item,true,'telegram'],[item,false,'missing'],[item,true,'']]);
}));

test('search controls have accessible labels, relationships and a polite empty/count announcement', () => withSearchDom(() => {
  const filter = search(); assert.equal(filter.input.type, 'search'); assert.equal(filter.input.getAttribute('aria-label'), 'Search settings');
  assert.equal(filter.input.getAttribute('aria-controls'), 'settings-panel'); assert.equal(filter.input.getAttribute('aria-describedby'), status(filter).id);
  assert.equal(status(filter).getAttribute('aria-live'), 'polite'); assert.equal(status(filter).getAttribute('aria-atomic'), 'true'); assert.equal(clear(filter).getAttribute('aria-label'), 'Clear search settings');
}));
