import type { BrowserWindow } from 'electron';
import type { AppView } from '../../shared/contracts/ipc.js';
import { DOCFOO_ID, isDocfoo } from '../../shared/docfoo/docfoo.js';
import type { Engine } from '../agents/engine.js';
import type { Store } from '../storage/store.js';

export async function sidebarModelUiSmoke(engine: Engine, store: Store, win: BrowserWindow, hooks: {
  action: (name: string, payload: unknown) => Promise<unknown>; publish: (view: AppView) => void;
}) {
  const placement = structuredClone(store.data.sidebar), active = store.data.activeBotId;
  const bot = store.data.bots.find(item => !isDocfoo(item.id))!;
  const js = <T>(code: string) => win.webContents.executeJavaScript(code) as Promise<T>;
  const delay = () => new Promise(resolve => setTimeout(resolve, 100));
  const publish = async () => { hooks.publish(engine.snapshot()); await delay(); };
  const close = () => js("document.querySelector('#modal:not(.hidden) .dialog-header button')?.click();true");
  const check = async (name: string, code: string) => { if (!await js<boolean>(code)) throw new Error(`Sidebar/model UI check failed: ${name}`); };
  const wait = async (name: string, code: string) => {
    for (let i = 0; i < 60; i++) { if (await js<boolean>(code)) return; await delay(); }
    throw new Error(`Sidebar/model UI wait failed: ${name}`);
  };
  const row = `.bot-row[data-bot-id="${bot.id}"]`;
  const menu = (selector: string) => js(`document.querySelector(${JSON.stringify(selector)}).dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:innerWidth-4,clientY:innerHeight-4}));true`);
  const clickMenu = (label: string) => js(`[...document.querySelectorAll('.context-menu:last-of-type .context-menu-item')].find(b=>b.querySelector('.context-menu-label')?.textContent===${JSON.stringify(label)}).click();true`);
  try {
    await close(); await hooks.action('activate', { botId: bot.id }); await publish();
    const host = await engine.getHost(bot.id); await publish();
    const profiles = JSON.stringify(store.data.bots), choices = JSON.stringify(store.data.lastBotSelection);
    await menu(row);
    await check('safe menu and viewport positioning', "(()=>{const m=document.querySelector('.context-menu'),r=m.getBoundingClientRect();return [...m.querySelectorAll('.context-menu-label')].map(n=>n.textContent).join(',')==='Pin,Move to,Delete bot'&&r.left>=9&&r.top>=9&&r.right<=innerWidth-9&&r.bottom<=innerHeight-9})()");
    await clickMenu('Move to');
    await check('move submenu supports keyboard focus', "document.querySelectorAll('.context-menu').length===2&&document.activeElement.closest('.context-menu')===document.querySelector('.context-menu:last-of-type')");
    await clickMenu('New collection');
    await wait('collection created from bot menu', `window.pikins.action('view').then(v=>v.data.sidebar.collections.some(c=>c.botIds.includes(${JSON.stringify(bot.id)})&&!${JSON.stringify(placement?.collections.map(item => item.id) ?? [])}.includes(c.id)))`);
    const group = store.data.sidebar!.collections.at(-1)!, header = `.bot-collection[data-collection-id="${group.id}"] .bot-collection-header`;
    await menu(header); await clickMenu('Rename');
    await wait('rename dialog opens', "document.getElementById('dialog-title')?.textContent==='Rename collection'");
    await js("(()=>{const input=document.querySelector('#modal .field input');input.value='Sidebar smoke group';input.dispatchEvent(new Event('input'));document.querySelector('#modal .primary').click();return true})()");
    await wait('rename persists', `document.getElementById('modal').classList.contains('hidden')&&window.pikins.action('view').then(v=>v.data.sidebar.collections.some(c=>c.id===${JSON.stringify(group.id)}&&c.name==='Sidebar smoke group'))`);
    await hooks.action('sidebar:collection-collapse', { id: group.id, collapsed: true }); await publish();
    await hooks.action('bot:pin', { botId: bot.id, pinned: true }); await hooks.action('bot:pin', { botId: DOCFOO_ID, pinned: true }); await publish();
    await check('Chief and DocFoo pins render at the larger size', `['${bot.id}','${DOCFOO_ID}'].every(id=>{const r=document.querySelector('.pinned-bots .bot-row[data-bot-id="'+id+'"]');return r?.classList.contains('pinned-bot')&&r.querySelector('.avatar').getBoundingClientRect().width===80})`);
    await check('pinned collection label retained', `document.querySelector(${JSON.stringify(row + ' .pinned-bot-collection')}).textContent==='Sidebar smoke group'`);
    await menu(row); await clickMenu('Unpin'); await publish();
    await check('Unpin returns to and expands the remembered collection', `document.querySelector(${JSON.stringify(row)}).closest('.bot-collection').dataset.collectionId===${JSON.stringify(group.id)}&&document.querySelector(${JSON.stringify(header)}).getAttribute('aria-expanded')==='true'`);
    await hooks.action('sidebar:collection-collapse', { id: group.id, collapsed: true }); await publish();
    await js("(()=>{const s=document.getElementById('search');s.value='Sidebar smoke group';s.dispatchEvent(new Event('input'));return true})()");
    await check('dragging is disabled while search filters rows',`document.querySelector(${JSON.stringify(row)}).draggable===false`);
    await check('collection-name search temporarily expands matching groups', `document.querySelector(${JSON.stringify(header)}).getAttribute('aria-expanded')==='true'&&document.querySelector(${JSON.stringify(row)}).getClientRects().length>0`);
    await js("document.getElementById('search').value='';document.getElementById('search').dispatchEvent(new Event('input'));true");
    await check('search does not overwrite saved collapse state', `document.querySelector(${JSON.stringify(header)}).getAttribute('aria-expanded')==='false'`);
    if (!store.data.sidebar!.collections.find(item => item.id === group.id)?.collapsed || JSON.stringify(store.data.bots) !== profiles || JSON.stringify(store.data.lastBotSelection) !== choices || await engine.getHost(bot.id) !== host) throw new Error('Sidebar presentation changed bot configuration or Pi state.');

    await js("document.getElementById('edit-bot').click();true");
    await js(`(async()=>{const {ModelSelect}=await import('./providers/model-select.js');const select=document.createElement('select');select.id='pending-model-smoke';select.required=true;const picker=new ModelSelect(select,'Fixture model');picker.setModels([{key:'openai/zeta',name:'Zeta model · openai'},{key:'anthropic/beta',name:'Beta model',provider:'anthropic'},{key:'openai/alpha',name:'Alpha model',provider:'openai'},{key:'openai/alpha',name:'Duplicate',provider:'openai'}],'Select a model…');const field=document.createElement('div');field.className='field';field.append(picker.element,select);document.querySelector('#modal .dialog-body').prepend(field);window.__pendingPicker=picker;window.__pendingModelChanges=0;select.addEventListener('change',()=>window.__pendingModelChanges++);return true})()`);
    await check('required native value and deduplicated provider groups', "(()=>{const s=document.getElementById('pending-model-smoke');return s.value===''&&s.required&&s.validity.valueMissing&&s.options[0].disabled&&s.options.length===4&&s.querySelectorAll('optgroup').length===2})()");
    await js("window.__pendingPicker.element.querySelector('summary').click();true");
    await check('provider groups and stable alphabetical ordering', "[...document.querySelectorAll('.model-popup .model-provider-heading')].map(n=>n.textContent).join(',')==='Anthropic,OpenAI,llama.cpp'&&[...document.querySelectorAll('.model-popup .model-choice')].map(b=>b.dataset.value).join(',')==='anthropic/beta,openai/alpha,openai/zeta'");
    await check('idle local provider is a hint, not a selectable model', "document.querySelectorAll('.model-popup .model-empty').length===1&&document.querySelector('.model-popup .model-empty').textContent==='No active model. Run llama-server on port 8080.'&&!document.querySelector('.model-popup .model-choice[data-value^=\"llamacpp/\"]')");
    await js("(()=>{const s=document.querySelector('.model-popup .model-search');s.value='openai alpha';s.dispatchEvent(new Event('input'));s.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));return true})()");
    await check('provider/name search plus Enter chooses the correct native value once', "document.getElementById('pending-model-smoke').value==='openai/alpha'&&window.__pendingModelChanges===1&&!document.querySelector('.model-popup')");
    await js("(()=>{window.__pendingPicker.element.querySelector('summary').click();const s=document.querySelector('.model-popup .model-search');s.value='no matching fixture';s.dispatchEvent(new Event('input'));return true})()");
    await check('empty search leaves selection unchanged', "!!document.querySelector('.model-empty')&&!document.querySelector('.model-popup .model-choice')&&document.getElementById('pending-model-smoke').value==='openai/alpha'");
    await js("(()=>{const s=document.querySelector('.model-popup .model-search');s.value='openai';s.dispatchEvent(new Event('input'));s.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true}));s.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));return true})()");
    await check('arrow navigation and legacy labels avoid duplicate provider suffixes', "document.getElementById('pending-model-smoke').value==='openai/zeta'&&window.__pendingModelChanges===2&&window.__pendingPicker.element.querySelector('summary').textContent==='Zeta model · openai'");
    await js("window.__pendingPicker.element.querySelector('summary').click();document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));true");
    await check('Escape closes only the active picker and restores focus', "!document.querySelector('.model-popup')&&!document.getElementById('modal').classList.contains('hidden')&&document.activeElement===window.__pendingPicker.element.querySelector('summary')");
    await js("window.__pendingPicker.select.disabled=true;window.__pendingPicker.sync();window.__pendingPicker.element.querySelector('summary').click();true");
    await check('disabled pickers cannot open', "!document.querySelector('.model-popup')&&window.__pendingPicker.element.querySelector('summary').getAttribute('aria-disabled')==='true'");
    return { sidebarOrganization: true, searchableModels: true };
  } finally {
    await js("window.__pendingPicker?.close(false);delete window.__pendingPicker;delete window.__pendingModelChanges;document.getElementById('search').value='';document.getElementById('search').dispatchEvent(new Event('input'));true");
    await close(); store.data.sidebar = placement; await store.save(); await hooks.action('activate', { botId: active }); await publish();
  }
}
