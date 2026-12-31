import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { app, type BrowserWindow } from 'electron';
import type { Engine } from '../agents/engine.js';

export function prepareStartupFaults(root: string): void {
  mkdirSync(path.join(root, 'pi'), { recursive: true }); mkdirSync(path.join(root, 'marimo'), { recursive: true });
  writeFileSync(path.join(root, 'pi', 'credentials.dpapi'), 'locked startup smoke original');
  writeFileSync(path.join(root, 'marimo', 'catalogue.json'), 'corrupt startup smoke original');
}
export async function checkEarlyShell(win: BrowserWindow): Promise<void> {
  const result = await win.webContents.executeJavaScript(`(async()=>{
    const intro=document.querySelector('.launch-intro'),wordmark=intro?.querySelector('.launch-wordmark'),bar=intro?.querySelector('[role=progressbar]');
    if(!window.pikins||typeof require!=='undefined'||document.title!=='PiKins'||wordmark?.textContent!=='PiKins'||!bar||getComputedStyle(intro).backgroundColor!=='rgb(0, 0, 0)'||document.querySelector('.launch-emblem,.launch-orbit,.launch-tagline,.launch-footer')||getComputedStyle(wordmark.querySelector('.pikins-k')).backgroundColor!==getComputedStyle(wordmark).color)return false;
    await window.pikins.action('window:max');const maximized=await window.pikins.action('window:state');await window.pikins.action('window:max');
    const blocked=await window.pikins.action('chat:send',{text:'must not run'}).then(()=>false,()=>true);
    return maximized.maximized&&blocked;
  })()`);
  if (result !== true) throw new Error('Early intro, controls or admission checks failed.');
  win.webContents.debugger.attach('1.3');
  try{
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
    if(!await win.webContents.executeJavaScript("matchMedia('(prefers-reduced-motion: reduce)').matches&&getComputedStyle(document.querySelector('.launch-loading-track'),'::after').animationName==='none'"))throw new Error('Intro ignored reduced motion.');
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[]});
    await new Promise(resolve=>setTimeout(resolve,1600));
    const capture=await win.webContents.debugger.sendCommand('Page.captureScreenshot',{format:'png'}) as {data:string};
    const file=path.join(app.getPath('userData'),'launch-intro-smoke.png');
    if(capture.data){writeFileSync(file,Buffer.from(capture.data,'base64'));console.log('PIKINS_INTRO_SHOT',file);}
  }finally{win.webContents.debugger.detach();}
}
export function holdOptionalInitialization(engine: Engine): { checkPendingReadiness(win: BrowserWindow, action: (name: string, payload: unknown) => Promise<unknown>): Promise<void>; finish(win: BrowserWindow, root: string): Promise<Record<string, boolean>> } {
  let release!: () => void, released = false, initialSnapshotHeld = false, readinessControls = false, earlyWorkBlocked = false, launchIntroHeld=false;
  const gate = new Promise<void>(resolve => { release = () => { released = true; resolve(); }; }), refresh = engine.refreshModels.bind(engine), initMarimo = engine.marimo.init.bind(engine.marimo);
  engine.refreshModels = async (force = false, allowNetwork = true, providers) => {
    if (allowNetwork && !providers) await gate;
    return refresh(force, false, providers);
  };
  engine.marimo.init = async () => { await gate; await initMarimo(); };
  return { async checkPendingReadiness(win, action) {
    const pending = await win.webContents.executeJavaScript(`(async()=>{
      window.__startupViewDelivered=false;
      void window.pikins.action('view').then(()=>{window.__startupViewDelivered=true});
      await new Promise(resolve=>setTimeout(resolve,200));
      const controls=await window.pikins.action('window:state');
      return {held:!window.__startupViewDelivered&&document.querySelectorAll('.bot-row').length===0,controls:typeof controls.maximized==='boolean',intro:!!document.querySelector('.launch-intro')&&!document.querySelector('.launch-intro').classList.contains('is-leaving')};
    })()`) as {held: boolean; controls: boolean;intro:boolean};
    initialSnapshotHeld = pending.held; readinessControls = pending.controls;launchIntroHeld=pending.intro;
    try { await action('chat:send',{}); } catch(error) { earlyWorkBlocked = error instanceof Error && error.message.includes('No external work can start yet'); }
    if (!initialSnapshotHeld || !readinessControls || !earlyWorkBlocked||!launchIntroHeld) throw new Error('Startup acknowledgment boundary did not hold views, retain controls, or block work.');
  }, async finish(win, root) {
    try {
      const noStartupGuardToast = await win.webContents.executeJavaScript("!document.getElementById('toast').textContent.includes('Core setup is finishing')&&window.__startupViewDelivered===true") as boolean;
      const controls = await win.webContents.executeJavaScript(`(async()=>{await window.pikins.action('window:max');const s=await window.pikins.action('window:state');await window.pikins.action('window:max');return s.maximized})()`);
      await win.webContents.executeJavaScript("document.getElementById('settings').click();document.getElementById('providers-tab').click()");
      const settings = await win.webContents.executeJavaScript("document.getElementById('dialog-title').textContent==='Settings & providers'&&document.getElementById('providers-tab-panel').textContent.includes('original file is preserved')&&[...document.querySelectorAll('#providers-tab-panel button')].some(b=>b.textContent==='Retry unlock')");
      const view = engine.snapshot();
      return { initialSnapshotHeld, readinessControls, earlyWorkBlocked, noStartupGuardToast, earlyShell: true,launchIntroHeld,
        launchIntroDismissed:await win.webContents.executeJavaScript("!document.getElementById('launch-intro')&&document.title==='PiKins'&&document.querySelector('#settings .pikins-wordmark').textContent==='PiKins'"),reducedMotion:true, windowControls: controls === true, settingsReachable: settings === true, optionalChecksStillPending: !released,
        credentialsIsolated: !!view.error, notebookFailureIsolated: !view.marimo?.installed && !!view.marimo?.error,
        originalsPreserved: readFileSync(path.join(root, 'pi', 'credentials.dpapi'), 'utf8') === 'locked startup smoke original' && readFileSync(path.join(root, 'marimo', 'catalogue.json'), 'utf8') === 'corrupt startup smoke original',
        noPlaintextCredentials: !existsSync(path.join(root, 'pi', 'auth.json')) };
    } finally { release(); await engine.startOptionalServices(); }
  } };
}
