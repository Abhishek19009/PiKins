import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { BrowserWindow } from 'electron';
import type { AppView } from '../../shared/contracts/ipc.js';
import type { BackupSummary, KoofrState } from '../../shared/backup/backup.js';
import { backupJob } from '../backup/backup-jobs.js';
import { restoreLifecycleSmoke } from './restore-lifecycle-smoke.js';
import { DOCFOO_ID } from '../../shared/docfoo/docfoo.js';
import type { Engine } from '../agents/engine.js';
import type { Store } from '../storage/store.js';
import type { AuthController } from '../providers/auth.js';

export async function featureUiSmoke(engine:Engine,store:Store,win:BrowserWindow,root:string,hooks:{action:(name:string,payload?:unknown)=>Promise<unknown>;confirmRestore:(summary:BackupSummary)=>Promise<boolean>;publish:(view:AppView)=>void;shot:(name:string)=>Promise<void>},auth:AuthController) {
  const previous={compaction:store.data.compaction,active:store.data.activeBotId,selection:store.data.lastBotSelection,sidebar:structuredClone(store.data.sidebar),appearance:{...store.data.appearance},docfoo:structuredClone(store.data.docfoo)},runtime=engine.getRuntime()!,modelsFile=path.join(root,'pi','models.json'),savedModels=existsSync(modelsFile)?readFileSync(modelsFile,'utf8'):undefined;
  const originalRefresh=engine.refreshModels.bind(engine),provider='feature-fixture',modelKey=`${provider}/reader`,created:string[]=[];
  const definition=(id:string)=>({id,name:id==='reader'?'Feature reader':'New catalogue model',reasoning:false,input:['text','image'] as ('text'|'image')[],cost:{input:0,output:0,cacheRead:0,cacheWrite:0},contextWindow:128000,maxTokens:4096});
  const register=(extra=false)=>runtime.registerProvider(provider,{baseUrl:'https://example.invalid/v1',api:'openai-completions',apiKey:'offline-feature-fixture',models:[definition('reader'),...(extra?[definition('fresh')]:[])]});
  const js=async<T>(code:string):Promise<T>=>{try{return await win.webContents.executeJavaScript(code) as T;}catch(error){console.error('PIKINS_FEATURE_JS_FAILED',code,error instanceof Error?error.message:String(error));throw error;}},delay=()=>new Promise(resolve=>setTimeout(resolve,80)),publish=async()=>{hooks.publish(engine.snapshot());await delay();};
  const wait=async(label:string,code:string)=>{for(let i=0;i<80;i++){if(await js<boolean>(code))return;await delay();}console.error('PIKINS_FEATURE_ASSERTION',label);throw new Error(`Feature UI timeout: ${label}`);};
  const check=async(label:string,code:string)=>{if(!await js<boolean>(code)){console.error('PIKINS_FEATURE_ASSERTION',label);throw new Error(`Feature UI failed: ${label}`);}};
  const close=()=>js("document.querySelector('#modal:not(.hidden) .dialog-header button')?.click();true");
  const add=async(name:string)=>{const bot=await store.addBot(name,'#59c3b0','',{modelKey,thinking:'off'});created.push(bot.id);return bot;};
  const row=(id:string)=>`.bot-row[data-bot-id="${id}"]`;
  const menu=async(id:string)=>{await js(`document.querySelector(${JSON.stringify(row(id))}).dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:100,clientY:130}));true`);};
  const menuDelete=()=>js("[...document.querySelectorAll('.context-menu-item')].find(button=>button.textContent==='Delete bot').click();true");
  const drop=async(id:string,section:string,before?:string)=>{
    await js(`(()=>{window.__botDrop=new DataTransfer();const source=document.querySelector(${JSON.stringify(row(id))});source.dispatchEvent(new DragEvent('dragstart',{dataTransfer:window.__botDrop,bubbles:true,cancelable:true}));return true})()`);
    await js(`(()=>{const target=document.querySelector('.bot-collection[data-collection-id="${section}"]'),before=${before?`document.querySelector(${JSON.stringify(row(before))})`:'null'},rect=(before??target).getBoundingClientRect(),clientX=rect.left+10,clientY=before?rect.top+2:rect.bottom-3;for(const type of ['dragover','drop'])target.dispatchEvent(new DragEvent(type,{dataTransfer:window.__botDrop,clientX,clientY,bubbles:true,cancelable:true}));return true})()`);
    await wait('drop persists',`window.pikins.action('view').then(view=>${section==='pinned'?`view.data.sidebar.pinned.includes('${id}')`:section==='unassigned'?`!view.data.sidebar.pinned.includes('${id}')&&view.data.sidebar.collections.every(group=>!group.botIds.includes('${id}'))`:`view.data.sidebar.collections.find(group=>group.id==='${section}').botIds.includes('${id}')`})`);await publish();
  };
  let releaseRun=()=>{},pendingRun:Promise<string>|undefined,koofrConfigured=false;
  try {
    await restoreLifecycleSmoke(win,root);
    const {inceptionUiSmoke}=await import('./ui-inception-smoke.js'),inception=await inceptionUiSmoke(engine,store,win,hooks);
    register();await originalRefresh(false,false);const one=await add('Feature One'),two=await add('Feature Two'),group=await store.createBotCollection(one.id),other=await store.createBotCollection(two.id);await hooks.action('activate',{botId:one.id});await close();await publish();
    const {popupSelectionUiSmoke}=await import('./ui-popup-selection-smoke.js');
    const popupSelection=await popupSelectionUiSmoke(win);
    await js("document.getElementById('plugins').click();document.querySelectorAll('.catalogue-tabs button')[1].click();document.querySelector('.skill-catalogue-controls .primary').click();true");
    const {skillEditorUiSmoke}=await import('./ui-skill-editor-smoke.js');await skillEditorUiSmoke(win,()=>engine.skills.list().length);await close();
    const {botDialogSizingUiSmoke}=await import('./ui-bot-dialog-sizing-smoke.js');
    const botDialogSizing=await botDialogSizingUiSmoke(win,{...engine.snapshot().data.appearance},{action:hooks.action,publish,shot:hooks.shot});
    const {correctnessUiSmoke}=await import('./ui-correctness-smoke.js');
    const correctness=await correctnessUiSmoke(engine,auth,win,root,hooks.publish);
    const {workspaceToolsSmoke}=await import('./workspace-tools-smoke.js'),workspace=await workspaceToolsSmoke(engine,root);
    const {sidebarShortcutsUiSmoke}=await import('./ui-sidebar-shortcuts-smoke.js'),sidebarShortcuts=await sidebarShortcutsUiSmoke(engine,store,win,modelKey,hooks);
    const {botCollectionDeleteUiSmoke}=await import('./ui-bot-collection-delete-smoke.js'),collectionDeletion=await botCollectionDeleteUiSmoke(engine,store,win,hooks);
    await drop(two.id,group,one.id);if(store.data.sidebar!.collections.find(item=>item.id===group)!.botIds.join(',')!==`${two.id},${one.id}`)throw new Error('Drag did not insert before the requested bot.');
    await js(`document.querySelector(${JSON.stringify(row(two.id))}).dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',altKey:true,bubbles:true,cancelable:true}));true`);await wait('keyboard reorder',`window.pikins.action('view').then(view=>view.data.sidebar.collections.find(group=>group.id==='${group}').botIds[1]==='${two.id}')`);
    await drop(one.id,'pinned');await hooks.action('sidebar:collection-collapse',{id:other,collapsed:true});await publish();await drop(one.id,other);await check('collapsed drop expands and unpins',`document.querySelector('.bot-collection[data-collection-id="${other}"] .bot-collection-header').getAttribute('aria-expanded')==='true'&&!document.querySelector(${JSON.stringify(row(one.id))}).classList.contains('pinned-bot')`);
    await drop(two.id,'unassigned');await check('drag only while unfiltered',`document.querySelector(${JSON.stringify(row(two.id))}).draggable`);
    await js("document.getElementById('search').value='Feature';document.getElementById('search').dispatchEvent(new Event('input'));true");await check('filtered drag disabled',`!document.querySelector(${JSON.stringify(row(two.id))}).draggable`);await js("document.getElementById('search').value='';document.getElementById('search').dispatchEvent(new Event('input'));true");
    for(const id of [store.data.bots.find(item=>item.role==='chief')!.id,DOCFOO_ID]){await menu(id);await check('protected delete stays disabled',"[...document.querySelectorAll('.context-menu-item')].find(button=>button.textContent==='Delete bot').disabled");await js("document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));true");}
    await hooks.action('activate',{botId:one.id});await publish();
    for(const theme of ['dark','light'] as const){await hooks.action('settings:appearance',{...previous.appearance,theme});await publish();await js("document.getElementById('edit-bot').click();document.querySelector('.bot-identity input').value='Unsaved name';document.querySelector('.bot-dialog textarea').value='Unsaved role';document.querySelector('.dialog-actions-secondary .danger').click();true");
      await wait('themed delete confirmation',"!!document.getElementById('app-confirmation')");await check('parent draft preserved, Cancel focused and theme matched',`document.getElementById('modal').inert&&document.querySelector('.bot-identity input').value==='Unsaved name'&&document.querySelector('.bot-dialog textarea').value==='Unsaved role'&&document.activeElement.dataset.confirmation==='cancel'&&getComputedStyle(document.querySelector('.confirmation-dialog')).backgroundColor===getComputedStyle(document.querySelector('.bot-dialog')).backgroundColor`);await hooks.shot(`themed-confirmation-${theme}`);
      await js("document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));true");await check('Escape closes only the confirmation',"!document.getElementById('app-confirmation')&&!document.getElementById('modal').inert&&!document.getElementById('modal').classList.contains('hidden')&&document.querySelector('.bot-identity input').value==='Unsaved name'");await close();
    }
    await menu(two.id);await menuDelete();await wait('context delete opens same confirmation',"document.getElementById('confirmation-title')?.textContent==='Delete Feature Two?'");await js("document.querySelector('[data-confirmation=accept]').click();true");await wait('context deletion removes bot',`window.pikins.action('view').then(view=>!view.data.bots.some(bot=>bot.id==='${two.id}'))`);
    await js("document.getElementById('settings').click();true");await wait('override section loaded',"document.querySelector('.override-status')?.textContent==='Select model to edit its token limits.'");
    await check('overrides starts without a selected model',"document.getElementById('override-model').value===''&&document.getElementById('override-model-value').textContent==='Select model'&&document.getElementById('edit-model-override').disabled");
    await check('compaction has exact dropdown choices and default',"[...document.getElementById('compaction-threshold').options].map(option=>option.value).join(',')==='58000,116000,232000,464000,928000'&&document.getElementById('compaction-threshold').value==='232000'&&document.getElementById('save-compaction').disabled");
    await js("document.getElementById('compaction-threshold').closest('.settings-disclosure').open=true;document.getElementById('compaction-threshold').value='116000';document.getElementById('compaction-threshold').dispatchEvent(new Event('change'));document.getElementById('save-compaction').click();true");
    await wait('global compaction setting saves through IPC',"document.getElementById('compaction-setting-status').textContent.startsWith('Saved for all bots.')&&document.getElementById('save-compaction').disabled");
    if(store.data.compaction?.thresholdTokens!==116000)throw new Error('Compaction setting was not persisted.');
    for(const thresholdTokens of [128000,232001,'232000',null]){
      if(!await hooks.action('settings:compaction',{thresholdTokens}).then(()=>false,()=>true))throw new Error('IPC accepted invalid compaction threshold.');
    }
    if(store.data.compaction?.thresholdTokens!==116000)throw new Error('Invalid compaction choice partially saved.');
    await close();await js("document.getElementById('settings').click();true");
    await check('saved compaction selection survives reopening Settings',"document.getElementById('compaction-threshold').value==='116000'");
    await js("document.getElementById('providers-tab').click();true");await wait('llama.cpp provider ready',"!!document.querySelector('.provider-row[data-provider-id=llamacpp]')");
    await check('llama.cpp has local instructions, logo and only refresh',"(()=>{const row=document.querySelector('.provider-row[data-provider-id=llamacpp]');return row.textContent.includes('Run llama-server on port 8080. No key or sign-in required.')&&row.querySelector('img').getAttribute('src').endsWith('/llamacpp.svg')&&row.querySelectorAll('button').length===1&&row.querySelector('button').textContent==='Refresh';})()");await js("document.querySelector('.provider-row[data-provider-id=llamacpp]').scrollIntoView({block:'center'});true");await delay();await hooks.shot('llamacpp-provider');await js("document.getElementById('settings-tab').click();true");
    await wait('Koofr local settings loaded',"!!document.getElementById('koofr-enabled')&&!document.getElementById('koofr-enabled').disabled");
    await check('Koofr defaults off with disabled actions',"!document.getElementById('koofr-enabled').checked&&document.getElementById('koofr-backup').disabled&&document.getElementById('koofr-restore').disabled&&document.getElementById('koofr-email').disabled");
    try{await hooks.action('koofr:test');throw new Error('Disabled Koofr allowed a cloud request.');}catch(error){if(!(error instanceof Error)||!error.message.includes('Enable Koofr'))throw error;}
    await js("document.getElementById('koofr-enabled').closest('.settings-disclosure').open=true;document.getElementById('koofr-enabled').click();true");await wait('Koofr enabled locally',"!document.getElementById('koofr-email').disabled");
    const koofrState=await hooks.action('koofr:state') as KoofrState;
    if(koofrState.secureStorage){
      await js("document.getElementById('koofr-email').value='offline@example.invalid';document.getElementById('koofr-email').dispatchEvent(new Event('input'));document.getElementById('koofr-password').value='offline-koofr-app-password';document.getElementById('koofr-password').dispatchEvent(new Event('input'));document.getElementById('koofr-save').click();true");
      await wait('Koofr sealed connection saved',"!document.getElementById('koofr-backup').disabled");koofrConfigured=true;
      if(readFileSync(path.join(root,'koofr-password.dpapi')).includes('offline-koofr-app-password'))throw new Error('Koofr app password was saved in plaintext.');
      await check('saved secret never echoed',"document.getElementById('koofr-password').value===''&&document.getElementById('koofr-password').placeholder.includes('Saved securely')");
      await js("document.getElementById('koofr-backup').click();true");await check('per-operation passphrase starts empty and needs confirmation',"document.getElementById('koofr-passphrase').type==='password'&&document.getElementById('koofr-passphrase-repeat').type==='password'&&document.getElementById('koofr-proceed').disabled");
      await js("document.getElementById('koofr-passphrase').value='offline snapshot passphrase';document.getElementById('koofr-passphrase-repeat').value='different';document.getElementById('koofr-passphrase').dispatchEvent(new Event('input'));true");await check('mismatched passphrase is rejected',"document.getElementById('koofr-proceed').disabled");
      await js("document.getElementById('koofr-cancel').click();true");await check('cancel clears unsaved passphrase',"document.getElementById('koofr-passphrase').value===''&&document.getElementById('koofr-passphrase-repeat').value===''");
    }
    await hooks.shot('koofr-settings');
    const decision=hooks.confirmRestore({createdAt:Date.now(),bots:store.data.bots.length,images:2,bytes:1024});
    await wait('Koofr destructive confirmation',"document.getElementById('confirmation-title')?.textContent==='Erase current data and restore?'");
    await check('explicit erase warning and safe default focus',"document.querySelector('.confirmation-message').textContent.includes('Your current configuration and chats will get erased')&&document.querySelector('[data-confirmation=accept]').classList.contains('danger')&&document.activeElement.dataset.confirmation==='cancel'");
    await hooks.shot('koofr-restore-confirmation');await js("document.querySelector('[data-confirmation=cancel]').click();true");if(await decision)throw new Error('Restore Cancel was not respected.');
    await js(`document.getElementById('override-model').closest('.settings-disclosure').open=true;document.getElementById('override-model').value=${JSON.stringify(modelKey)};document.getElementById('override-model').dispatchEvent(new Event('change'));document.getElementById('edit-model-override').click();true`);
    await js("for(const [id,value] of [['override-context-window','64000'],['override-max-tokens','2048']]){const input=document.getElementById(id);input.value=value;input.dispatchEvent(new Event('input'));}document.getElementById('save-model-override').click();true");
    await wait('overrides saved',"document.querySelector('.override-status').textContent.startsWith('Saved.')");if(runtime.getModel(provider,'reader')!.maxTokens!==2048||!readFileSync(modelsFile,'utf8').includes('64000'))throw new Error('Override was not applied/persisted.');
    await check('selected override badge',"!document.querySelector('#override-model-value').nextElementSibling.classList.contains('hidden')");await hooks.shot('custom-overrides');await close();await publish();await js("document.getElementById('more-options').click();document.querySelector('#model-picker summary').click();true");
    await check('chat picker selected and row badges plus refresh',`!document.querySelector('#model-picker summary .model-override-badge').classList.contains('hidden')&&!!document.querySelector('.model-choice[data-value="${modelKey}"] .model-override-badge')&&!!document.querySelector('.model-popup .model-refresh')`);
    let refreshCalled=false;engine.refreshModels=async(force=false)=>{refreshCalled=force;register(true);return originalRefresh(false,false);};
    await js("document.querySelector('.model-popup .model-refresh').click();true");await wait('picker refresh discovers new model',`!!document.querySelector('.model-choice[data-value="${provider}/fresh"]')`);if(!refreshCalled)throw new Error('Refresh UI did not request a forced catalogue update.');await check('refresh retains selected model',`document.getElementById('model').value==='${modelKey}'`);engine.refreshModels=originalRefresh;
    await js("document.querySelector('.model-popup .model-search').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));document.getElementById('more-options').click();document.getElementById('create').click();true");
    await check('creation starts collapsed with remembered selections',`!document.getElementById('create-model-connection').open&&document.getElementById('create-model').value==='${modelKey}'&&document.querySelector('.connection-summary').textContent.includes('Feature reader')`);await hooks.shot('create-model-connection-collapsed');await js("document.getElementById('create-model-connection').open=true;document.querySelector('#create-model-connection .model-trigger').scrollIntoView({block:'center'});document.querySelector('#create-model-connection .model-trigger').click();true");
    await wait('creation picker includes override status',`!!document.querySelector('.model-choice[data-value="${modelKey}"] .model-override-badge')`);await close();
    if(!engine.snapshot().docfoo?.modelOptions?.find(item=>item.key===modelKey)?.overridden)throw new Error('DocFoo model selectors did not receive override status.');
    const host=await engine.getHost(one.id),gate=new Promise<void>(resolve=>{releaseRun=resolve;});let began=false;
    host.session.agent.streamFunction=async model=>{began=true;await gate;const response={role:'assistant' as const,content:[{type:'text' as const,text:'Offline fixture complete'}],stopReason:'stop' as const,timestamp:Date.now(),api:model.api,provider:model.provider,model:model.id,usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}};return {async *[Symbol.asyncIterator](){yield {type:'done' as const,reason:'stop' as const,message:response};},async result(){return response;}} as never;};
    pendingRun=engine.run(one.id,'Offline override timing fixture');for(let i=0;i<80&&!began;i++)await delay();if(!began)throw new Error('SDK timing fixture did not start.');
    await js("window.__trayDraft=document.getElementById('message');window.__trayDraft.value='Keep my tray draft.';true");
    win.close();await delay();
    if(win.isDestroyed()||win.isVisible()||!engine.isBusy(one.id))throw new Error('Closing to tray interrupted the running bot or destroyed the window.');
    win.show();await delay();
    await check('tray hiding preserves the same UI and unsent draft',"window.__trayDraft===document.getElementById('message')&&window.__trayDraft.value==='Keep my tray draft.'");
    await js("window.__trayDraft.value='';delete window.__trayDraft;true");
    if(koofrConfigured){try{await hooks.action('koofr:backup',{passphrase:'offline snapshot passphrase'});throw new Error('A running bot allowed Backup.');}catch(error){if(!(error instanceof Error)||!error.message.includes('Wait for all bots'))throw error;}}
    await engine.setModelOverride(modelKey,{contextWindow:90000,maxTokens:3000});if(host.session.model!.maxTokens!==2048||!engine.isBusy(one.id))throw new Error('Saving overrides interrupted or changed a running request.');releaseRun();await pendingRun;pendingRun=undefined;const next=await engine.getHost(one.id);if(next.session.model!.maxTokens!==3000)throw new Error('Next safe request did not receive new limits.');
    await publish();await js("document.getElementById('settings').click();true");await wait('reset editor ready',"document.querySelector('.override-status')?.textContent==='Select model to edit its token limits.'");await js(`document.getElementById('override-model').value='${modelKey}';document.getElementById('override-model').dispatchEvent(new Event('change'));document.getElementById('edit-model-override').click();document.getElementById('reset-model-override').click();true`);await wait('limits reset',"document.querySelector('.override-status').textContent.startsWith('Saved.')");if(runtime.getModel(provider,'reader')!.maxTokens!==4096)throw new Error('Reset did not restore catalogue limits.');await close();await publish();
    const snapshotWork=path.join(root,'.koofr-ui-smoke-work');rmSync(snapshotWork,{recursive:true,force:true});
    try{
      const encrypted=path.join(root,'offline-koofr-worker.pkbak');
      try{
        await backupJob({kind:'create',root,stage:path.join(snapshotWork,'content'),output:encrypted,passphrase:'offline snapshot passphrase'},()=>{});
        await backupJob({kind:'prepare',root,stage:path.join(snapshotWork,'restored'),input:encrypted,passphrase:'offline snapshot passphrase'},()=>{});
        if(readFileSync(encrypted).includes('offline-koofr-app-password')||!existsSync(path.join(snapshotWork,'restored','pikins.json')))throw new Error('Electron snapshot worker round trip failed.');
      }catch(error){console.error('PIKINS_KOOFR_WORKER_ERROR',error instanceof Error?error.message:'Unknown worker error');throw error;}finally{rmSync(encrypted,{force:true});}
    }finally{rmSync(snapshotWork,{recursive:true,force:true});}
    return {...inception,...popupSelection,skillDraftTabs:true,...botDialogSizing,...correctness,...workspace,...sidebarShortcuts,...collectionDeletion,compactionSetting:true,closeToTray:true,dragDrop:true,themedDialogs:true,modelOverrides:true,catalogueRefresh:true,koofrSettings:true,koofrConfirmation:true,koofrWorker:true,restoreLifecycle:true};
  }finally{
    releaseRun();await pendingRun?.catch(()=>{});engine.refreshModels=originalRefresh;await hooks.action('koofr:configure',{enabled:false});await js("document.querySelector('#app-confirmation [data-confirmation=cancel]')?.click();document.getElementById('search').value='';document.getElementById('search').dispatchEvent(new Event('input'));delete window.__botDrop;true");await close();
    for(const id of created){await engine.prepareBotDeletion(id);engine.forgetBot(id);store.data.bots=store.data.bots.filter(item=>item.id!==id);}runtime.unregisterProvider(provider);if(savedModels===undefined)rmSync(modelsFile,{force:true});else writeFileSync(modelsFile,savedModels);
    store.data.compaction=previous.compaction;store.data.sidebar=previous.sidebar;store.data.lastBotSelection=previous.selection;store.data.docfoo=previous.docfoo;await store.save();await originalRefresh(false,false);await hooks.action('settings:appearance',previous.appearance);await hooks.action('activate',{botId:previous.active});await publish();
  }
}
