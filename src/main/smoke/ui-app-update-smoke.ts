import type { BrowserWindow } from 'electron';
import { AppUpdater } from '../app/updates/app-updater.js';
import type { AppUpdateState } from '../../shared/app/app-update.js';
import type { AppRelease } from '../app/updates/app-release.js';

export async function appUpdateUiSmoke(win: BrowserWindow, hooks: { version: string; get(): AppUpdater; set(value: AppUpdater): void; emit(state: AppUpdateState): void; shot(name: string): Promise<void> }) {
  const original = hooks.get(), js = <T>(code: string) => win.webContents.executeJavaScript(code) as Promise<T>;
  const delay = () => new Promise(resolve => setTimeout(resolve, 80));
  const wait = async (code: string) => { for (let i = 0; i < 60; i++) { if (await js<boolean>(code)) return; await delay(); } throw new Error(`Update card UI check failed: ${code}`); };
  const close = () => js("document.querySelector('#modal:not(.hidden) .dialog-header button')?.click();true");
  let lookups = 0, downloads = 0, restarts = 0, idle = false;
  const next = hooks.version.split('.').map(Number); next[2] = next[2]! + 1; const version = next.join('.');
  const fixture = new AppUpdater({ version: hooks.version, mode: 'portable', changed: hooks.emit,
    release: async () => { lookups++; await delay(); return { version } as AppRelease; },
    prepare: async (_release, _signal, progress) => { downloads++; progress('downloading', 25); await delay(); await hooks.shot('settings-update-downloading'); progress('verifying'); await delay(); return { version, cleanup: async () => {} }; },
    restart: async () => { if (!idle) return false; restarts++; return true; }
  });
  try {
    await close(); hooks.set(fixture); await js("document.getElementById('settings').click()");
    await wait(`document.getElementById('app-update-version')?.textContent===${JSON.stringify(`PiKins ${hooks.version}`)}&&!document.getElementById('app-update-check').disabled`);
    await wait("document.querySelector('.settings-pane>section:first-of-type h3')?.textContent==='Appearance'&&document.querySelector('.settings-pane>section:last-of-type h3')?.textContent==='Update & App data'&&document.getElementById('app-update-check').textContent==='Check for Updates'&&document.getElementById('app-update-status').getAttribute('aria-live')==='polite'");
    await js("document.getElementById('app-update-card').querySelector('.settings-disclosure').open=true;document.getElementById('app-update-card').scrollIntoView({block:'center'});true");
    if (lookups) throw new Error('Opening Settings unexpectedly checked GitHub.');
    await hooks.shot('settings-update');
    await js("document.getElementById('app-update-check').click();document.getElementById('app-update-check').click()");
    await wait("document.getElementById('app-update-check').textContent==='Restart & Install'&&!document.getElementById('app-update-check').disabled&&document.getElementById('app-update-status').textContent.includes('Finish active work')");
    if (lookups !== 1 || downloads !== 1 || restarts !== 0) throw new Error('Update did not deduplicate clicks or preserve active work.');
    await hooks.shot('settings-update-ready');
    const [width, height] = win.getSize();
    try { win.setSize(900,590); await delay(); await wait("(()=>{const body=document.querySelector('.settings-dialog .dialog-body'),button=document.getElementById('app-update-check');return body.scrollWidth<=body.clientWidth&&button.getBoundingClientRect().width>100})()"); await hooks.shot('settings-update-narrow'); }
    finally { win.setSize(width,height); await delay(); }
    await close(); await js("document.getElementById('settings').click()"); await wait("document.getElementById('app-update-check').textContent==='Restart & Install'");await js("document.getElementById('app-update-card').querySelector('.settings-disclosure').open=true;document.getElementById('app-update-card').scrollIntoView({block:'center'});true");
    idle = true; await js("document.getElementById('app-update-check').click()"); await wait("document.getElementById('app-update-check').textContent==='Restarting…'&&document.getElementById('app-update-check').disabled");
    if (Number(restarts) !== 1 || downloads !== 1) throw new Error('Restart & Install redownloaded the update.');
    await close(); fixture.dispose();
    const failing = new AppUpdater({ version: hooks.version, mode: 'installed', changed: hooks.emit, release: async () => { throw new Error('Offline fixture: GitHub unavailable.'); }, prepare: async () => { throw new Error('must not download'); }, restart: async () => { throw new Error('must not restart'); } });
    hooks.set(failing); await js("document.getElementById('settings').click()"); await wait("!document.getElementById('app-update-check').disabled"); await js("document.getElementById('app-update-check').click()");
    await wait("document.querySelector('#app-update-card').dataset.phase==='error'&&!document.getElementById('app-update-check').disabled&&document.getElementById('app-update-status').textContent.includes('GitHub unavailable')");
    await js("document.getElementById('app-update-card').querySelector('.settings-disclosure').open=true;document.getElementById('app-update-card').scrollIntoView({block:'center'});true");await hooks.shot('settings-update-error'); failing.dispose();
    return { updateCard: true, updateProgress: true, updateDeferredRestart: true, updateRetry: true };
  } finally { await close(); hooks.set(original); hooks.emit(original.snapshot()); fixture.dispose(); }
}
