import type { BrowserWindow } from 'electron';
import type { AppView } from '../../shared/contracts/ipc.js';
import { DOCFOO_ID, isDocfoo } from '../../shared/docfoo/docfoo.js';
import type { Engine } from '../agents/engine.js';
import type { Store } from '../storage/store.js';

export async function botCollectionDeleteUiSmoke(engine: Engine, store: Store, win: BrowserWindow, hooks: {
  action: (name: string, payload: unknown) => Promise<unknown>;
  publish: (view: AppView) => void;
  shot: (name: string) => Promise<void>;
}) {
  const original = structuredClone(store.data.sidebar), profiles = JSON.stringify(store.data.bots), active = store.data.activeBotId;
  const bot = store.data.bots.find(item => !isDocfoo(item.id) && item.role !== 'chief') ?? store.data.bots[0]!;
  const js = <T>(code: string) => win.webContents.executeJavaScript(code) as Promise<T>;
  const delay = () => new Promise(resolve => setTimeout(resolve, 80));
  const publish = async () => { hooks.publish(engine.snapshot()); await delay(); };
  const check = async (label: string, code: string) => { if (!await js<boolean>(code)) throw new Error(`Collection deletion UI check failed: ${label}`); };
  const wait = async (label: string, code: string) => {
    for (let i = 0; i < 80; i++) { if (await js<boolean>(code)) return; await delay(); }
    throw new Error(`Collection deletion UI timeout: ${label}`);
  };
  const header = (id: string) => `.bot-collection[data-collection-id="${id}"] .bot-collection-header`;
  const menu = (id: string, keyboard = false) => js(`(()=>{const h=document.querySelector(${JSON.stringify(header(id))});h.focus();h.dispatchEvent(${keyboard ? "new KeyboardEvent('keydown',{key:'F10',shiftKey:true,bubbles:true,cancelable:true})" : "new MouseEvent('contextmenu',{clientX:100,clientY:160,bubbles:true,cancelable:true})"});return true})()`);
  const chooseDelete = () => js("[...document.querySelectorAll('.context-menu-item')].find(b=>b.querySelector('.context-menu-label')?.textContent==='Delete collection').click();true");
  try {
    await js("if(document.getElementById('toggle-sidebar').getAttribute('aria-expanded')!=='true')document.getElementById('toggle-sidebar').click();true");
    const id = await hooks.action('sidebar:collection-create', { botIds: [bot.id, DOCFOO_ID] }) as string;
    await hooks.action('sidebar:collection-rename', { id, name: 'Delete only this collection' });
    await hooks.action('sidebar:collection-collapse', { id, collapsed: true });
    await hooks.action('bot:pin', { botId: DOCFOO_ID, pinned: true });
    await publish();
    const placement = JSON.stringify(store.data.sidebar), pins = [...store.data.sidebar!.pinned], kept = JSON.stringify(store.data.sidebar!.collections.filter(item => item.id !== id));
    for (const method of ['cancel', 'escape', 'backdrop']) {
      await menu(id); await chooseDelete();
      await wait('confirmation opens', "document.getElementById('confirmation-title')?.textContent==='Delete collection?'");
      await check('explicit preservation warning and safe default focus', "document.getElementById('confirmation-message').textContent.includes('No bots or chats will be deleted.')&&document.getElementById('confirmation-message').textContent.includes('Pinned bots stay pinned.')&&document.activeElement.dataset.confirmation==='cancel'");
      if (method === 'cancel') await hooks.shot('delete-bot-collection-confirmation');
      await js(method === 'cancel' ? "document.querySelector('[data-confirmation=cancel]').click();true" : method === 'escape' ? "document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));true" : "document.getElementById('app-confirmation').click();true");
      await wait('cancellation closes confirmation', "!document.getElementById('app-confirmation')");
      if (JSON.stringify(store.data.sidebar) !== placement) throw new Error('Cancelling collection deletion changed sidebar placement.');
      await check('cancel preserves collection and restores focus', `!!document.querySelector(${JSON.stringify(header(id))})&&document.activeElement===document.querySelector(${JSON.stringify(header(id))})`);
    }
    await menu(id); await chooseDelete();
    await wait('confirmation is ready', "!!document.querySelector('[data-confirmation=accept]')");
    await js("document.querySelector('[data-confirmation=accept]').click();true");
    await wait('collection removed through IPC', `window.pikins.action('view').then(v=>!v.data.sidebar.collections.some(c=>c.id===${JSON.stringify(id)}))`);
    await wait('collection removed from DOM', `!document.querySelector(${JSON.stringify(header(id))})`);
    await check('member is visible in Unassigned and deleted header is not left focused', `document.querySelector('.bot-row[data-bot-id="${bot.id}"]').closest('.bot-collection').dataset.collectionId==='unassigned'&&document.querySelector('.bot-row[data-bot-id="${bot.id}"]').getClientRects().length>0&&document.activeElement.id==='create-bot-collection'`);
    await check('pinned DocFoo stays pinned without a stale collection label', `document.querySelector('.pinned-bots .bot-row[data-bot-id="${DOCFOO_ID}"]')?.classList.contains('pinned-bot')&&document.querySelector('.bot-row[data-bot-id="${DOCFOO_ID}"] .pinned-bot-collection').classList.contains('hidden')`);
    if (JSON.stringify(store.data.sidebar!.pinned) !== JSON.stringify(pins) || JSON.stringify(store.data.bots) !== profiles || store.data.activeBotId !== active) throw new Error('Deleting a collection changed pins, bot profiles or active selection.');
    if (JSON.stringify(store.data.sidebar!.collections) !== kept) throw new Error('Deleting a collection changed an unrelated collection.');

    const empty = await hooks.action('sidebar:collection-create', {}) as string;
    await publish(); await menu(empty, true);
    await check('keyboard menu exposes the destructive collection-only action', "[...document.querySelectorAll('.context-menu-item')].some(b=>b.classList.contains('context-menu-danger')&&b.textContent==='Delete collection')");
    await js("document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'End',bubbles:true,cancelable:true}));document.activeElement.click();true");
    await wait('keyboard deletion asks for confirmation', "!!document.querySelector('[data-confirmation=accept]')");
    await js("document.querySelector('[data-confirmation=accept]').click();true");
    await wait('empty collection removed', `window.pikins.action('view').then(v=>!v.data.sidebar.collections.some(c=>c.id===${JSON.stringify(empty)}))`);
    const expected = JSON.stringify(store.data.sidebar);
    for (const invalid of [null, 42, '', 'pinned', 'unassigned', id]) {
      let rejected = false;
      try { await hooks.action('sidebar:collection-delete', { id: invalid }); } catch { rejected = true; }
      if (!rejected || JSON.stringify(store.data.sidebar) !== expected) throw new Error('Invalid collection deletion was accepted or partially changed placement.');
    }
    return { botCollectionDeletion: true, botCollectionDeleteCancellation: true };
  } finally {
    await js("document.querySelector('#app-confirmation [data-confirmation=cancel]')?.click();document.activeElement?.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));true");
    await store.transaction(() => { store.data.sidebar = original; });
    await publish();
  }
}
