import type { BrowserWindow } from 'electron';
import type { ComposioAccount } from '../../shared/contracts/ipc.js';

export async function appsAccountsUiSmoke(win: BrowserWindow, service: { status: () => unknown; accounts: () => Promise<unknown> }, hooks: { publish(): Promise<void>; shot(name: string): Promise<void> }) {
  const previous = { status: service.status, accounts: service.accounts }, js = <T>(code: string) => win.webContents.executeJavaScript(code) as Promise<T>;
  const check = async (label: string, code: string) => { if (!await js<boolean>(code)) throw new Error(`Apps account UI failed: ${label}`); };
  const wait = async (code: string) => { for (let i = 0; i < 60; i++) { if (await js<boolean>(code)) return; await new Promise(resolve => setTimeout(resolve, 50)); } throw new Error(`Apps account UI timeout: ${code}`); };
  const close = () => js("document.querySelector('#modal:not(.hidden) .dialog-header button')?.click();true");
  let revision = 0, calls = 0, failure = false, data: ComposioAccount[] = [], gate = Promise.resolve(), release = () => {};
  service.status = () => ({ configured: true, grantCount: 0, accountsRevision: revision });
  service.accounts = async () => { calls++; await gate; if (failure) throw new Error('Offline accounts fixture'); return data; };
  try {
    await close(); await hooks.publish(); await js("document.getElementById('plugins').click();true");
    await wait("!!document.querySelector('.plugin-installed-empty')&&!document.getElementById('refresh-plugin-accounts').disabled");
    await check('compact empty state', "document.querySelector('.plugin-installed-empty').getBoundingClientRect().height<140&&!document.querySelector('.plugins-pane').textContent.includes('Make your team more capable')");
    await hooks.shot('apps-installed-empty-compact');
    data = [{ id: 'offline-gmail', toolkit: 'gmail', alias: 'Work', displayName: '', status: 'INITIATED' }]; revision++; await hooks.publish();
    await wait("document.querySelector('.plugin-installed .connection-state')?.textContent==='INITIATED'");
    await check('pending accounts suppress the empty banner', "!document.querySelector('.plugin-installed-empty')");
    await js("window.__accountCard=document.querySelector('.plugin-installed .plugin-card');true");
    gate = new Promise(resolve => { release = resolve; });
    await js("document.getElementById('refresh-plugin-accounts').click();true");
    await check('refresh keeps cards visible without another loading message', "window.__accountCard===document.querySelector('.plugin-installed .plugin-card')&&!document.querySelector('.plugins-pane').textContent.includes('Loading connected accounts')&&document.getElementById('refresh-plugin-accounts').disabled");
    release(); await wait("!document.getElementById('refresh-plugin-accounts').disabled");
    await check('unchanged result retains the original card', "window.__accountCard===document.querySelector('.plugin-installed .plugin-card')");
    data = [{ ...data[0]!, status: 'ACTIVE' }]; revision++; await hooks.publish();
    await wait("document.querySelector('.plugin-installed .connection-state')?.textContent==='Connected'");
    await check('connection event enables bot grants', "[...document.querySelectorAll('.plugin-installed button')].some(button=>button.textContent==='Grant to bot')");
    await hooks.shot('apps-installed-connected');
    await js("window.__accountCard=document.querySelector('.plugin-installed .plugin-card');true");
    const beforeFocus = calls; await js("window.dispatchEvent(new Event('focus'));true"); await wait("!document.getElementById('refresh-plugin-accounts').disabled");
    if (calls !== beforeFocus + 1) throw new Error('Returning from browser sign-in did not refresh exactly once.');
    failure = true; await js("document.getElementById('refresh-plugin-accounts').click();true"); await wait("document.getElementById('plugin-accounts-status').textContent.includes('Offline accounts fixture')");
    await check('offline refresh retains the existing cards', "window.__accountCard===document.querySelector('.plugin-installed .plugin-card')");
    failure = false; gate = new Promise(resolve => { release = resolve; }); await js("document.getElementById('refresh-plugin-accounts').click();document.querySelectorAll('.plugin-tabs button')[1].click();true");
    release(); await wait("!!document.querySelector('.plugin-browser .plugin-search')");
    await check('late account result cannot overwrite Explore apps', "!document.querySelector('.plugin-browser .connection-state')");
  } finally { release(); service.status = previous.status; service.accounts = previous.accounts; await close(); await js('delete window.__accountCard;true'); }
}
