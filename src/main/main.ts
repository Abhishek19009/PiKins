import { app, BrowserWindow, dialog, ipcMain, Notification, shell, session, safeStorage, clipboard } from "electron";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { writeFile } from 'node:fs/promises';
import { createServer } from "node:http";
import path from "node:path";
import os from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Store, createBot } from "./storage/store.js";
import { deleteBot } from './agents/bot-deletion.js';
import { AppUpdater } from './app/updates/app-updater.js';
import { AppTray } from './app/app-tray.js';
import { latestAppRelease } from './app/updates/app-release.js';
import { prepareAppUpdate, armAppUpdate, acknowledgeAppUpdate, previousAppUpdateError, type PreparedInstall } from './app/updates/app-update-install.js';
import { openBotWorkspace } from "./workspace/workspace.js";
import { browserAddress } from './browser/browser-files.js';
import { THINKING_LEVELS, validateBotSelection } from "../shared/agents/bot-selection.js";
import { DEFAULT_BOT_APPEND_PROMPT } from "../shared/agents/prompt-default.js";
import { configureMemoryLearning, editSavedMemory } from '../shared/chat/memory/memory.js';
import { Engine } from "./agents/engine.js";
import { takeStartupWindow } from './app/startup-window.js';
import { StartupReadiness } from './app/startup-readiness.js';
import { declareProfileCompatibility } from './storage/profile-compatibility.js';
import { Scheduler } from "./agents/scheduler.js";
import { scheduledPrompt } from "./agents/routine-prompt.js";
import { AuthController } from "./providers/auth.js";
import { SecureCredentials } from "./security/secure-credentials.js";
import { ComposioService } from "./integrations/composio/composio.js";
import { ComposioSecret } from './integrations/composio/composio-secret.js';
import { createTelegram, telegramAction } from './integrations/telegram/index.js';
import { redactSecrets } from "./security/redact.js";
import { validateResources } from "../shared/app/resources.js";
import { parseCompactionSettings } from '../shared/app/compaction.js';
import { parseResearchSettings } from '../shared/app/research.js';
import { parseSpeechHotkey, parseSpeechSettings, speechSettings } from '../shared/speech/speech.js';
import { approvalDecision } from '../shared/security/permissions.js';
import { SpeechService } from './speech/speech.js';
import { SpeechInput } from './speech/speech-input.js';
import { AppShortcutInput } from './app/app-shortcuts.js';
import { PermissionNotifications, permissionNotificationBackground } from './security/permission-notifications.js';
import { QnaNotifications } from './security/qna-notifications.js';
import { chatFailureMessage } from './chat/chat-failure.js';
import { speechCredential, saveSpeechKey } from './providers/openrouter-key.js';
import { APPEARANCE_CANVAS } from "../shared/app/appearance.js";
import { isAvatarVariant } from '../shared/avatars/avatar.js';
import { parseAccessories, type AvatarAccessories } from '../shared/avatars/avatar-accessories.js';
import type { WindowState } from "../shared/contracts/ipc.js";
import { ViewUpdates } from "./ipc/view-updates.js";
import { appUserModelId } from '../shared/app/windows-identity.js';
import { DialogRequests } from './ipc/dialog-bridge.js';
import { appearanceBridgeSmoke } from "./smoke/appearance-bridge-smoke.js";
import { IMAGE_MAX_COUNT, type ChatImage } from '../shared/media/media.js';
import { skillDocument, skillDraft, composeSkill } from './skills/skills.js';
import { Attachments, withoutAttachmentFile } from './media/attachments.js';
import { textFile } from './media/chat-files.js';
import { attachmentFiles, validFileId, type ChatFile } from '../shared/media/chat-files.js';
import { ATTACHMENT_TOTAL_MAX_BYTES, ATTACHMENT_TOTAL_TEXT_MAX_BYTES, type AttachmentContent } from '../shared/media/attachments.js';
import type { Bot, Routine, ChatDraft } from "../shared/contracts/ipc.js";
import { isDocfoo, assertOrdinaryBot } from '../shared/docfoo/docfoo.js';
import { KoofrBackup } from './integrations/koofr/koofr-backup.js';
import { finishRestore, recoverRestore } from './backup/backup-restore.js';
import { validBotId } from './backup/backup-content.js';
import { restoreWarning } from '../shared/backup/backup.js';
import { MarimoViewer } from './integrations/marimo/marimo-viewer.js';
import { NOTEBOOK_MAX_BYTES, validNotebookId, notebookLink } from '../shared/integrations/marimo/marimo.js';
const dirname=path.dirname(fileURLToPath(import.meta.url));
const appIcon=path.join(dirname,'../renderer/assets',process.platform==='win32'?'icon.ico':'icon.png');
const smoke=process.env.PIKINS_SMOKE==="1";
if(process.platform==='win32')app.setAppUserModelId(appUserModelId(app.isPackaged,smoke));
const startupSmoke=smoke&&process.env.PIKINS_STARTUP_SMOKE==='1';
let startupFixture: ReturnType<typeof import('./smoke/startup-smoke.js')['holdOptionalInitialization']> | undefined;
const liveSmoke=smoke&&process.env.PIKINS_LIVE_SMOKE==="1";
const composioSmoke=smoke&&process.env.PIKINS_COMPOSIO_SMOKE==="1";
const docfooSmoke=smoke&&process.env.PIKINS_DOCFOO_SMOKE==='1';
const readingSmoke=smoke&&process.env.PIKINS_READING_SMOKE==='1';
const marimoSmoke=smoke&&process.env.PIKINS_MARIMO_SMOKE==='1';
const featureSmoke=smoke&&process.env.PIKINS_FEATURE_SMOKE==='1';
const telegramSmoke=smoke&&process.env.PIKINS_TELEGRAM_SMOKE==='1';
const chiefSmoke=smoke&&process.env.PIKINS_CHIEF_SMOKE==='1';
const historySmoke=smoke&&process.env.PIKINS_HISTORY_SMOKE==='1';
const browserWorkspaceSmoke=smoke&&process.env.PIKINS_BROWSER_WORKSPACE_SMOKE==='1';
const uiSmoke=smoke&&(process.env.PIKINS_UI_SMOKE==="1"||docfooSmoke||featureSmoke||marimoSmoke||telegramSmoke||chiefSmoke||historySmoke||readingSmoke);
if(featureSmoke)app.commandLine.appendSwitch('use-fake-device-for-media-stream');
const startupWindow = takeStartupWindow();
if(!smoke&&!startupWindow)app.setPath('userData',path.join(app.getPath('appData'),'PiKins'));
if(smoke&&!startupWindow)app.setPath("userData",mkdtempSync(path.join(os.tmpdir(),"pikins-smoke-")));
let win:BrowserWindow, store:Store, engine:Engine, scheduler:Scheduler, auth:AuthController, composio:ComposioService;
let telegram: ReturnType<typeof createTelegram>;
let speech: SpeechService, speechInput: SpeechInput;
let permissionNotifications: PermissionNotifications | undefined;
let qnaNotifications: QnaNotifications | undefined;
let marimoViewer: MarimoViewer;
let appUpdater:AppUpdater,appUpdateRestarting=false,appUpdateQuitting=false;
let pendingUpdateCancellation:(()=>Promise<void>)|undefined;
let appTray:AppTray|undefined,launchReady=false;
const startupReadiness=new StartupReadiness();
let smokePreviewOverride:ReturnType<Engine["snapshot"]>|null=null;
let koofr:KoofrBackup|undefined,backupView:ReturnType<Engine['snapshot']>|null=null,backupRestarting=false,activeStateActions=0;
const backupSafeAction=(name:string)=>['view','app-update:state','app-update:check','koofr:state','telegram:state','dialog:respond','window:state','window:min','window:max','window:close','data:reveal','speech:cancel','speech:release','speech:context'].includes(name);
const error=(e:unknown)=>e instanceof Error?e.message:String(e);
const viewUpdates=new ViewUpdates();
const dialogRequests=new DialogRequests(request=>emit('app:dialog',request));
function emit(channel:string,payload:unknown):void{if(channel==="app:view")viewUpdates.reset();if(win&&!win.isDestroyed())win.webContents.send(channel,payload);}
function windowState():WindowState{return {maximized:win.isMaximized()};}
function publishWindowState():void{if(win&&!win.isDestroyed())win.webContents.send("app:window-state",windowState());}
function showMainWindow():void {
  if(appTray&&win&&!win.isDestroyed()){appTray.show();return;}
  const target=BrowserWindow.getAllWindows()[0];if(!target)return;
  if(target.isMinimized())target.restore();target.show();target.focus();
}
function notify(title:string,body:string):void{if(smoke){console.warn('PIKINS_SMOKE_NOTIFICATION',title,redactSecrets(body));return;}if(Notification.isSupported()) {const n=new Notification({title,body,icon:appIcon});n.on("click",showMainWindow);n.show();}}
function publish():void{
  if (store) permissionNotifications?.sync(store.data.approvals);
  if (store && engine) qnaNotifications?.sync(store.data.bots.flatMap(bot => engine.qna.pendingFor(bot.id)));
  if(!launchReady||!engine||koofr?.busy||backupRestarting)return;
  if(smokePreviewOverride){emit("app:view",smokePreviewOverride);return;}
  const next=viewUpdates.next(engine.snapshot(),store.revision);if(!next||!win||win.isDestroyed())return;
  win.webContents.send(next.full?"app:view":"app:update",next.full??next.update);
}
function resyncAfterFailure():void{
  viewUpdates.reset();try{publish();}catch{}
}
function chatFailure(e:unknown):void{
  resyncAfterFailure();
  emit("app:warning",chatFailureMessage(e));
}
const attachments=new Map<string,AttachmentContent & {botId:string}>();
function cacheAttachment(botId:string,value:AttachmentContent,previousId?:unknown):ChatDraft['attachment']{
  store.availableBot(botId);
  const previous=typeof previousId==='string'?attachments.get(previousId):undefined;
  if(typeof previousId==='string'&&!previous)throw new Error('Attachment draft expired or changed. Attach the files again.');
  if(previous&&previous.botId!==botId)throw new Error('This attachment belongs to another bot.');
  value={...value,files:value.files??attachmentFiles(value.text)};
  if(previous)value={text:[previous.text,value.text].filter(Boolean).join('\n\n'),images:[...previous.images,...value.images],names:[...previous.names,...value.names],files:[...(previous.files??[]),...(value.files??[])]};
  if(value.images.length>IMAGE_MAX_COUNT||value.names.length>16)throw new Error('Attach at most 8 images and 16 files to one message.');
  if(!value.names.length)return null;
  if(Buffer.byteLength(value.text)>ATTACHMENT_TOTAL_TEXT_MAX_BYTES||(value.files??[]).reduce((sum,file)=>sum+file.bytes,0)+value.images.reduce((sum,image)=>sum+Buffer.byteLength(image.data,'base64'),0)>ATTACHMENT_TOTAL_MAX_BYTES)throw new Error('Attachment draft exceeds the message size limit (64 MB files, 800 KB legacy text).');
  const refs=value.images.map(image=>engine.media.fromContent(image,false)).filter((image):image is ChatImage=>!!image),id=randomUUID();engine.files.track(botId,value.files??[]);engine.media.trackDraft(refs);attachments.set(id,{...value,botId});if(previous)removeAttachment(previousId as string);
  setTimeout(()=>removeAttachment(id),30*60_000).unref();return {id,names:value.names,images:refs,files:value.files};
}
function cacheLoadedAttachment(botId:string,value:AttachmentContent,previousId?:unknown):ChatDraft['attachment']{
  try{return cacheAttachment(botId,value,previousId);}catch(error){engine.files.release(botId,value.files??[]);throw error;}
  finally{engine.media.releaseDraft(value.images.map(part=>engine.media.fromContent(part,false)).filter((image):image is ChatImage=>!!image));}
}
function removeAttachment(id:string):void {const value=attachments.get(id);if(!value)return;attachments.delete(id);engine.files.release(value.botId,value.files??[]);engine.media.releaseDraft(value.images.map(part=>engine.media.fromContent(part,false)).filter((image):image is ChatImage=>!!image));}
function permittedImage(p:Record<string,unknown>):ChatImage {
  const item=botFrom(p.botId);if(item.id!==store.data.activeBotId||typeof p.id!=='string')throw new Error('Image is not available in the selected chat.');
  const view=engine.snapshot().views.find(v=>v.bot.id===item.id),image=view?.messages.flatMap(m=>m.images??[]).find(i=>i.id===p.id);
  if(image)return image;
  for(const value of attachments.values())if(value.botId===item.id)for(const part of value.images){const ref=engine.media.fromContent(part,false);if(ref?.id===p.id)return ref;}
  throw new Error('Image is no longer in this chat or draft.');
}
const validString=(v:unknown,max=12000):v is string=>typeof v==="string"&&v.length<=max;
const obj=(v:unknown):Record<string,unknown>=>v&&typeof v==="object"&&!Array.isArray(v)?v as Record<string,unknown>:{};
function botFrom(v:unknown):Bot {if(!validString(v,100))throw new Error("Bot ID required");return store.availableBot(v);}
function assertBotControl(ownerId: string): void {
  const viewer = store.availableBot(store.data.activeBotId); store.availableBot(ownerId);
  if (viewer.role !== 'chief' && viewer.id !== ownerId) throw new Error('Open the owning bot or Chief to control this request.');
}
async function attach(botId:string):Promise<AttachmentContent> {
  const selection=await dialog.showOpenDialog(win,{title:'Attach documents, text or images',properties:['openFile','multiSelections'],filters:[{name:'Documents, text and images',extensions:['pdf','pptx','docx','xlsx','txt','md','markdown','json','csv','ts','js','tsx','jsx','py','html','css','yaml','yml','png','jpg','jpeg','webp']},{name:'All text-based files (contents validated)',extensions:['*']}]});
  return selection.canceled?{text:'',images:[],names:[]}:new Attachments(engine.files,engine.media).paths(botId,selection.filePaths);
}
function permittedFile(p:Record<string,unknown>):{botId:string;ref:ChatFile}{
  const bot=botFrom(p.botId);assertOrdinaryBot(bot.id);if(bot.id!==store.data.activeBotId||typeof p.id!=='string')throw new Error('File is not available in the selected chat.');
  const available=[...(engine.snapshot().views.find(view=>view.bot.id===bot.id)?.messages.flatMap(message=>message.files??[])??[]),...[...attachments.values()].filter(value=>value.botId===bot.id).flatMap(value=>value.files??[])];
  return {botId:bot.id,ref:engine.files.get(bot.id,p.id,available)};
}
async function action(name:string,raw:unknown):Promise<unknown>{
  if(name==='view')await startupReadiness.wait();
  if(!launchReady&&!['view','window:state','window:min','window:max','window:close','data:reveal','dialog:respond','auth:providers','speech:status','speech:context','speech:release','speech:cancel'].includes(name))throw new Error('Core setup is finishing. No external work can start yet.');
  if(engine?.closing&&!backupSafeAction(name))throw new Error('PiKins is closing. New work is blocked; retry Quit if shutdown failed.');
  if(appUpdateRestarting&&!['view','app-update:state','window:state','dialog:respond'].includes(name))throw new Error('PiKins is restarting to apply its verified update.');
  if((koofr?.busy||backupRestarting)&&!backupSafeAction(name))throw new Error('Wait for the Koofr operation to finish before changing app state.');
  const tracked=!backupSafeAction(name);if(tracked)activeStateActions++;
  try{return await dispatchAction(name,raw);}finally{if(tracked)activeStateActions--;}
}
async function dispatchAction(name:string, raw:unknown):Promise<unknown>{
  const p=obj(raw), bot=()=>botFrom(p.botId);
  if(name.startsWith('telegram:'))return telegramAction(telegram,name,p,{
    confirmDisconnect:()=>dialogRequests.request({title:'Disconnect Telegram?',message:'Remove this machine’s bot token and owner pairing? Running Telegram work will be stopped. The Telegram bot itself is not deleted.',confirmLabel:'Disconnect',danger:true}),
    open:async url=>{await shell.openExternal(url);},
  });
  if(name.startsWith('browser:')&&typeof p.botId==='string')assertOrdinaryBot(p.botId);
  if((name.startsWith('browser:tab-')||name.startsWith('browser:annotation'))&&bot().id!==store.data.activeBotId)throw new Error('Select the owning bot before controlling its browser.');
  const annotationRequest=()=>{
    if(!Number.isSafeInteger(p.tabId)||!Number.isSafeInteger(p.documentId))throw new Error('Browser tab and document IDs required.');
    return {browser:engine.browser(bot().id),tabId:p.tabId as number,documentId:p.documentId as number};
  };
  if (['bot:update','bot:memory','bot:workspace','bot:workspace-clear','bot:workspace-open','bot:chief','bot:delete','model:set','thinking:set','chat:undo','chat:edit','chat:edit-draft','chat:compact','chat:attach','chat:attach-data','chat:remove-file'].includes(name)) assertOrdinaryBot(bot().id);
  switch(name){
    case "view":return backupView??engine.snapshot();
    case 'chat:history':return engine.historyPage(bot().id,p.direction,p.revision);
    case 'app-update:state':return appUpdater.snapshot();
    case 'app-update:check':return appUpdater.check();
    case 'koofr:state':return koofr!.state();
    case 'koofr:configure':return koofr!.configure(raw);
    case 'koofr:test':return koofr!.test();
    case 'koofr:backup':return koofr!.backup(p.passphrase);
    case 'koofr:restore':return koofr!.restore(p.snapshot,p.passphrase);
    case 'dialog:respond':return dialogRequests.respond(p.id,p.confirmed);
    case 'speech:status':return speech.status();
    case 'speech:models-refresh':return speech.refreshModels();
    case 'speech:key-save':{
      if(auth.busy)throw new Error('Finish the provider login first.');
      await saveSpeechKey(engine.getRuntime(),p.key);await engine.refreshModels(false,false,['openrouter']);return true;
    }
    case 'speech:context':speechInput.updateContext(raw);return true;
    case 'speech:prepare':{
      const item=bot();if(item.id!==store.data.activeBotId)throw new Error('Select this bot before recording.');
      if(speech.busy)throw new Error('Wait for the current transcription or cancel it.');
      return speechInput.prepare(p.id,item.id,async()=>!!(await speech.status()).configured);
    }
    case 'speech:release':speechInput.release(p.id);return true;
    case 'speech:cancel':speech.cancel(p.id);speechInput.release(p.id);return true;
    case 'speech:transcribe':bot();return speech.transcribe(raw);
    case 'subagent-setup:save': {
      const item=bot();assertOrdinaryBot(item.id);assertBotControl(item.id);
      if(!validString(p.id,200))throw new Error('Setup ID required.');
      return engine.subagentSetup.save(item.id,p.id,p.settings);
    }
    case 'subagent-setup:cancel': {
      const item=bot();assertOrdinaryBot(item.id);assertBotControl(item.id);
      if(!validString(p.id,200))throw new Error('Setup ID required.');
      return engine.subagentSetup.cancel(item.id,p.id);
    }
    case 'subagent-setup:workspace': {
      const item=bot();assertOrdinaryBot(item.id);assertBotControl(item.id);
      if(!validString(p.id,200))throw new Error('Setup ID required.');
      engine.subagentSetup.assertPending(item.id,p.id,'workspace');
      const pick=await dialog.showOpenDialog(win,{title:`Choose ${item.name}'s coding workspace`,properties:['openDirectory']});
      if(pick.canceled)return false;
      engine.subagentSetup.assertPending(item.id,p.id,'workspace');
      await store.updateBot(item.id,b=>{b.workspace=pick.filePaths[0]??null;});
      engine.approvals.cancelBot(item.id);engine.approvals.revoke(item.id);
      engine.subagentSetup.workspaceChanged(item.id);engine.resetBot(item.id);return true;
    }
    case 'permissions:get':assertOrdinaryBot(bot().id);return engine.approvals.permissionsFor(bot().id);
    case 'permissions:revoke':{
      const item=bot();assertOrdinaryBot(item.id);
      if(p.tool!==undefined&&!validString(p.tool,200))throw new Error('Invalid permission type.');
      engine.approvals.revoke(item.id,p.tool as string|undefined);return engine.approvals.permissionsFor(item.id);
    }
    case 'models:refresh':return engine.refreshModels(true);
    case 'models:local-refresh':return engine.refreshModels(true,true,['llamacpp']);
    case 'models:overrides':return engine.modelOverrides();
    case 'models:override-set':{if(!validString(p.key,1000)||!p.key)throw new Error('Model key required.');return engine.setModelOverride(p.key,p.override);}
    case "window:state":return windowState();
    case "window:min":win.minimize();return true;
    case "window:max":win.isMaximized()?win.unmaximize():win.maximize();return true;
    case "window:close":win.close();return true;
    case "link:open":{
      if(!validString(p.url,2000))throw new Error("Invalid link.");
      const target=new URL(p.url);
      if(!["https:","http:"].includes(target.protocol)||target.username||target.password)throw new Error("Only web links can be opened.");
      await shell.openExternal(target.href);return true;
    }
    case "activate":{const item=bot();await engine.activate(item.id);if(isDocfoo(item.id)&&engine.docfoo.installed&&!engine.docfoo.busy)void engine.docfoo.refresh().catch(()=>{});return true;}
    case 'bot:pin':{if(typeof p.pinned!=='boolean')throw new Error('Invalid pin choice.');await store.pinBot(bot().id,p.pinned);return true;}
    case 'bot:move':{if(p.collectionId!==null&&!validString(p.collectionId,100))throw new Error('Choose a bot collection.');await store.moveBot(bot().id,p.collectionId as string|null);return true;}
    case 'bot:place':{if(!validString(p.sectionId,100)||p.beforeBotId!==null&&!validString(p.beforeBotId,100))throw new Error('Invalid sidebar drop.');await store.placeSidebarBot(bot().id,p.sectionId,p.beforeBotId as string|null);return true;}
    case 'bots:move':{if(!Array.isArray(p.botIds)||p.collectionId!==null&&!validString(p.collectionId,100))throw new Error('Select bots and a destination collection.');await store.moveBots(p.botIds,p.collectionId as string|null);return true;}
    case 'bots:place':{if(!Array.isArray(p.botIds)||!validString(p.sectionId,100)||p.beforeBotId!==null&&!validString(p.beforeBotId,100))throw new Error('Invalid sidebar drop.');await store.placeSidebarBots(p.botIds,p.sectionId,p.beforeBotId as string|null);return true;}
    case 'sidebar:collection-create':{if(p.botIds!==undefined&&!Array.isArray(p.botIds))throw new Error('Select available bots.');const ids=p.botIds??(p.botId===undefined?undefined:bot().id);return store.createBotCollection(ids as string|string[]|undefined);}
    case 'sidebar:collection-rename':{if(!validString(p.id,100)||!validString(p.name,70))throw new Error('Invalid collection name.');await store.renameBotCollection(p.id,p.name);return true;}
    case 'sidebar:collection-delete':{if(!validString(p.id,100)||!p.id)throw new Error('Choose a bot collection.');await store.deleteBotCollection(p.id);return true;}
    case 'sidebar:collection-reorder':{if(!validString(p.id,100)||!['up','down'].includes(String(p.direction)))throw new Error('Invalid collection move.');await store.reorderBotCollection(p.id,p.direction as 'up'|'down');return true;}
    case 'sidebar:collection-collapse':{if(!validString(p.id,100)||typeof p.collapsed!=='boolean')throw new Error('Invalid collection state.');await store.collapseBotCollection(p.id,p.collapsed);return true;}
    case "bot:create":{
      if(!validString(p.name,70)||!p.name.trim())throw new Error("Bot name required.");
      const variant=p.avatarVariant;if(variant!==undefined&&!isAvatarVariant(variant))throw new Error('Invalid avatar variant.');
      const accessories=p.accessories===undefined?undefined:parseAccessories(p.accessories);if(accessories===null)throw new Error('Invalid avatar accessories.');
      const selection=validateBotSelection(engine.snapshot().models,p.modelKey,p.thinking);
      if(p.memoryLearningEnabled!==undefined&&typeof p.memoryLearningEnabled!=='boolean')throw new Error('Invalid memory learning setting.');
      const next=await store.addBot(p.name.trim(),validString(p.color,25)&&/^#[0-9a-fA-F]{6}$/.test(p.color)?p.color:"#6b89ff",validString(p.instructions,4000)?p.instructions:"",selection,variant,accessories,p.memoryLearningEnabled!==false);
      await engine.activate(next.id);return next.id;
    }
    case "bot:update":{
      const item=bot(),updates:Partial<Bot>={};
      if(p.name!==undefined){if(!validString(p.name,70)||!p.name.trim())throw new Error("Name required.");updates.name=p.name.trim();}
      if(p.instructions!==undefined){if(!validString(p.instructions,4000))throw new Error("Instructions too long.");updates.instructions=p.instructions;}
      if(p.color!==undefined){if(!validString(p.color,25)||!/^#[0-9a-fA-F]{6}$/.test(p.color))throw new Error("Invalid color.");updates.color=p.color;}
      if(p.avatarVariant!==undefined){if(!isAvatarVariant(p.avatarVariant))throw new Error('Invalid avatar variant.');updates.avatarVariant=p.avatarVariant;}
      if(p.accessories!==undefined){const accessories=parseAccessories(p.accessories);if(!accessories)throw new Error('Invalid avatar accessories.');updates.accessories=accessories;}
      if(p.defaultModelKey!==undefined){if(p.defaultModelKey!==null&&(!validString(p.defaultModelKey,200)||!engine.snapshot().models.some(m=>m.key===p.defaultModelKey)))throw new Error("Model unavailable.");updates.defaultModelKey=p.defaultModelKey;}
      if(p.defaultThinking!==undefined){if(p.defaultThinking!==null&&(!validString(p.defaultThinking,30)||!(THINKING_LEVELS as readonly string[]).includes(p.defaultThinking)))throw new Error("Invalid thinking level.");updates.defaultThinking=p.defaultThinking;}
      if(p.memoryLearningEnabled!==undefined&&typeof p.memoryLearningEnabled!=='boolean')throw new Error('Invalid memory learning setting.');
      const reset=(['name','instructions','defaultModelKey','defaultThinking'] as const).some(key=>key in updates&&updates[key]!==item[key]);
      await store.transaction(() => { Object.assign(item,updates);if(typeof p.memoryLearningEnabled==='boolean')configureMemoryLearning(item,p.memoryLearningEnabled); });
      if(p.memoryLearningEnabled===false)await engine.memoryMaintenance.cancel(item.id);
      if(reset)engine.resetBot(item.id);publish();return true;
    }
    case "bot:memory":{
      const item=bot();if(!Array.isArray(p.memory)||p.memory.length>100||p.memory.some(v=>!validString(v,500)))throw new Error("Invalid memory.");
      const memory=(p.memory as string[]).map(v=>v.trim()).filter(Boolean);
      if(memory.length!==item.memory.length||memory.some((value,index)=>value!==item.memory[index])){await store.transaction(() => { editSavedMemory(item,memory); });await engine.memoryMaintenance.cancel(item.id);engine.resetBot(item.id);}return true;
    }
    case "bot:workspace":{
      const item=bot();const pick=await dialog.showOpenDialog(win,{title:`Choose ${item.name}'s coding workspace`,properties:["openDirectory"]});
      if(pick.canceled)return false;store.availableBot(item.id);
      const previous=item.workspace;
      await store.transaction(() => { item.workspace=pick.filePaths[0]??null; });
      if(item.workspace!==previous){engine.approvals.cancelBot(item.id);engine.approvals.revoke(item.id);}
      engine.subagentSetup.workspaceChanged(item.id);engine.resetBot(item.id);return item.workspace;
    }
    case "bot:workspace-open":return openBotWorkspace(bot(),folder=>shell.openPath(folder));
    case "bot:workspace-clear":{const item=bot();await store.transaction(() => { item.workspace=null; });engine.approvals.cancelBot(item.id);engine.approvals.revoke(item.id);engine.subagentSetup.workspaceChanged(item.id);engine.resetBot(item.id);return true;}
    case "bot:chief":{
      const item=bot();for(const candidate of store.data.bots)store.availableBot(candidate.id);
      await store.transaction(() => { for(const b of store.data.bots)b.role=b.id===item.id?'chief':'bot'; });
      for(const b of store.data.bots)engine.resetBot(b.id);engine.chiefChanged();return true;
    }
    case "bot:delete":{
      const item=bot();
      await deleteBot(store,item.id,{
        busy:id=>engine.isBusy(id),prepare:id=>engine.prepareBotDeletion(id),clearStorage:clearBotBrowser,
        forget:(id,grants)=>{
          composio.forgetBot(id,grants);engine.forgetBot(id);
          for(const [attachmentId,value] of attachments)if(value.botId===id)removeAttachment(attachmentId);
        },
      });
      await engine.activate(store.data.activeBotId);return true;
    }
    case "chat:send":{
      const item=bot();if(!validString(p.text,12000))throw new Error("Invalid message.");
      if (isDocfoo(item.id)) {
        if (p.attachmentId) throw new Error('DocFoo accepts text queries only; scan documents in its space.');
        engine.docfoo.validateQuery(p.text);
        void engine.run(item.id,p.text).catch(chatFailure); publish(); return true;
      }
      const attachment=validString(p.attachmentId,100)?attachments.get(p.attachmentId):undefined;
      if(typeof p.attachmentId==='string'&&!attachment)throw new Error('Attachment draft expired. Attach the files again.');
      if(attachment&&attachment.botId!==item.id)throw new Error("This attachment belongs to another bot.");
      if(!p.text.trim()&&!attachment)throw new Error("Enter a message.");
      engine.skills.validateReferences(p.text);
      if(attachment){engine.files.retain(item.id,attachment.files??[]);for(const image of attachment.images)engine.media.fromContent(image);removeAttachment(p.attachmentId as string);}
      if(engine.snapshot().views.filter(v=>v.busy).length>=4)emit("app:warning","More than four bots are running. Model/API costs and memory can rise quickly.");
      const task=p.text.trim()?p.text:attachment?`Please analyze attached file(s): ${attachment.names.join(', ')}`:p.text;
      const message=[task,attachment?.text].filter(Boolean).join("\n\n");
      void engine.run(item.id,message,attachment?.images,undefined,undefined,p.text).catch(chatFailure);publish();return true;
    }
    case "chat:attach":{
      const item=bot(),result=await attach(item.id);if(!result.names.length)return null;return cacheLoadedAttachment(item.id,result,p.attachmentId);
    }
    case 'chat:attach-data':{
      const item=bot(),value=await new Attachments(engine.files,engine.media).data(item.id,p.files);return cacheLoadedAttachment(item.id,value,p.attachmentId);
    }
    case 'chat:remove-file':{
      const item=bot();if(!validString(p.attachmentId,100)||!validFileId(p.fileId))throw new Error('Attachment draft and file IDs required.');
      const previous=attachments.get(p.attachmentId);if(!previous)throw new Error('Attachment draft expired or changed.');
      if(previous.botId!==item.id)throw new Error('This attachment belongs to another bot.');
      const next=cacheAttachment(item.id,withoutAttachmentFile(previous,p.fileId));removeAttachment(p.attachmentId);return next;
    }
    case 'chat:discard-attachment':{const item=bot();if(typeof p.id==='string'&&attachments.get(p.id)?.botId===item.id)removeAttachment(p.id);return true;}
    case 'chat-file:read':{const {botId,ref}=permittedFile(p);if(ref.kind!=='text')throw new Error('Use Open or ask the bot to inspect this document.');return {file:ref,text:textFile(engine.files.read(botId,ref))};}
    case 'chat-file:open':{const {botId,ref}=permittedFile(p);if(ref.kind==='text')throw new Error('Text files use the in-app preview.');const failure=await shell.openPath(engine.files.viewPath(botId,ref));if(failure)throw new Error(failure);return true;}
    case 'chat:copy-answer':if(!validString(p.text,64*1024*1024))throw new Error('Answer copy exceeds the 64-million-character safety limit.');clipboard.writeText(redactSecrets(p.text));return true;
    case 'chat:export-answer':{
      if(!validString(p.text,64*1024*1024))throw new Error('Answer export exceeds the 64-million-character safety limit.');
      const text=redactSecrets(p.text),pick=await dialog.showSaveDialog(win,{title:'Save complete answer',defaultPath:'PiKins-answer.md',filters:[{name:'Markdown',extensions:['md']},{name:'Text',extensions:['txt']}]});
      if(pick.canceled||!pick.filePath)return false;await writeFile(pick.filePath,text,'utf8');return true;
    }
    case 'chat-file:save':{const {botId,ref}=permittedFile(p),extension=path.extname(ref.name).slice(1);const pick=await dialog.showSaveDialog(win,{title:'Save chat file',defaultPath:ref.name,...(extension?{filters:[{name:'File',extensions:[extension]}]}:{})});if(pick.canceled||!pick.filePath)return false;permittedFile(p);writeFileSync(pick.filePath,engine.files.read(botId,ref));return true;}
    case 'media:read':return engine.media.displayData(permittedImage(p),p.preview===true);
    case 'media:copy':clipboard.writeImage(await engine.media.clipboardImage(permittedImage(p)));return true;
    case 'media:save':{
      const image=permittedImage(p),extension=image.mimeType==='image/jpeg'?'jpg':image.mimeType.split('/')[1]!;
      const selection=await dialog.showSaveDialog(win,{title:'Save image',defaultPath:/\.(png|jpe?g|webp)$/i.test(image.name)?image.name:`${image.name}.${extension}`,filters:[{name:'Image',extensions:[extension]}]});
      if(selection.canceled||!selection.filePath)return false;writeFileSync(selection.filePath,engine.media.read(image));return true;
    }
    case 'marimo:status':return engine.marimo.snapshot();
    case 'marimo:install':await engine.marimo.install();return true;
    case 'marimo:cancel-install':engine.marimo.cancelInstall();return true;
    case 'marimo:uninstall':await engine.marimo.uninstall();return true;
    case 'marimo:list':return engine.marimo.list();
    case 'marimo:create':if(!validString(p.name,100))throw new Error('Notebook name required.');return engine.marimo.write({name:p.name});
    case 'marimo:import':{
      const selection=await dialog.showOpenDialog(win,{title:'Import Marimo notebook',properties:['openFile'],filters:[{name:'Marimo Python notebook',extensions:['py']}]});
      const file=selection.filePaths[0];if(selection.canceled||!file)return null;
      if(!file.toLowerCase().endsWith('.py')||!statSync(file).isFile()||statSync(file).size>NOTEBOOK_MAX_BYTES)throw new Error('Choose a .py notebook at most 2 MB.');
      const content=new TextDecoder('utf-8',{fatal:true}).decode(readFileSync(file));return engine.marimo.write({name:path.basename(file,'.py'),content});
    }
    case 'marimo:export':{
      if(!validNotebookId(p.id))throw new Error('Invalid notebook ID.');const document=engine.marimo.read(p.id);
      const name=document.name.replace(/[<>:"/\\|?*\x00-\x1f]/g,'_');const selection=await dialog.showSaveDialog(win,{title:'Export Marimo notebook',defaultPath:`${name}.py`,filters:[{name:'Marimo Python notebook',extensions:['py']}]});
      if(selection.canceled||!selection.filePath)return false;writeFileSync(selection.filePath,engine.marimo.read(p.id).content,'utf8');return true;
    }
    case 'marimo:copy-link':if(!validNotebookId(p.id))throw new Error('Invalid notebook ID.');engine.marimo.read(p.id);clipboard.writeText(notebookLink(p.id));return true;
    case 'marimo:delete':{
      if(!validNotebookId(p.id))throw new Error('Invalid notebook ID.');const notebook=engine.marimo.read(p.id);
      if(!await dialogRequests.request({title:'Delete notebook?',message:`Permanently delete ${notebook.name} and any files saved in its notebook folder. This shared notebook is used by all bots and is not in Koofr backups.`,confirmLabel:'Delete notebook',danger:true}))return false;
      await engine.marimo.remove(p.id);return true;
    }
    case 'marimo:open':{
      if(!validNotebookId(p.id)||!validNotebookId(p.requestId))throw new Error('Invalid notebook open request.');
      const running=engine.marimo.snapshot();
      if(running.activeNotebookId&&running.activeNotebookId!==p.id){
        if(!await dialogRequests.request({title:'Switch running notebook?',message:`Terminate ${running.activeNotebookName} before opening the next notebook? This stops Python and bot execution, clears its permissions and loses in-memory state. Saved notebook files remain.`,confirmLabel:'Terminate and switch',danger:true}))return null;
        if(engine.marimo.snapshot().activeRequestId!==running.activeRequestId)throw new Error('Notebook session changed. Try opening again.');
        await engine.marimo.close(running.activeNotebookId,running.activeRequestId!);
      }
      await marimoViewer.open(p.id,p.requestId);return {id:p.id,name:engine.marimo.read(p.id).name};
    }
    case 'marimo:bounds':{
      if(!validNotebookId(p.id)||!validNotebookId(p.requestId)||typeof p.visible!=='boolean')throw new Error('Invalid notebook layout.');const rect=obj(p.rect);
      if(!['x','y','width','height'].every(key=>typeof rect[key]==='number'))throw new Error('Invalid notebook bounds.');marimoViewer.bounds(p.id,p.requestId,rect as unknown as import('../shared/contracts/ipc.js').LayoutRect,p.visible);return true;
    }
    case 'marimo:close':case 'marimo:minimize':if(!validNotebookId(p.id)||!validNotebookId(p.requestId))throw new Error('Invalid notebook minimize request.');marimoViewer.minimize(p.id,p.requestId);return true;
    case 'marimo:terminate':{
      if(!validNotebookId(p.id)||!validNotebookId(p.requestId))throw new Error('Invalid notebook termination request.');
      const running=engine.marimo.snapshot();if(running.activeNotebookId!==p.id||running.activeRequestId!==p.requestId)throw new Error('Notebook session changed. Refresh its controls.');
      if(!await dialogRequests.request({title:'Terminate notebook runtime?',message:`Stop Python and bot execution in ${running.activeNotebookName}? In-memory state and live execution grants will be cleared. Saved notebook files remain.`,confirmLabel:'Terminate',danger:true}))return false;
      if(engine.marimo.snapshot().activeRequestId!==p.requestId)throw new Error('Notebook session changed. Refresh its controls.');
      await engine.marimo.close(p.id,p.requestId);return true;
    }
    case 'marimo:revoke-execution':{
      if(!validNotebookId(p.id)||!validNotebookId(p.requestId)||!validString(p.botId,100))throw new Error('Invalid notebook permission request.');assertOrdinaryBot(p.botId);
      engine.marimo.revokeExecution(p.id,p.requestId,p.botId);return true;
    }
    case 'skills:list':return engine.skills.list();
    case 'skills:copy':if(!validString(p.id,100))throw new Error('Skill ID required.');{const copy=await engine.skills.copy(p.id);engine.notify();return copy;}
    case 'skills:document':if(!validString(p.id,100))throw new Error('Skill ID required.');return engine.skills.document(p.id);
    case 'skills:parse':if(!validString(p.markdown,200000))throw new Error('Invalid skill document.');return skillDocument(p.markdown);
    case 'skills:draft':if(!validString(p.markdown,200000))throw new Error('Invalid skill draft.');return skillDraft(p.markdown);
    case 'skills:compose':{
      if(!validString(p.markdown,200000)||!validString(p.name,64)||!validString(p.description,1024)||!validString(p.body,200000))throw new Error('Invalid skill fields.');return composeSkill(p.markdown,p.name,p.description,p.body);
    }
    case 'skills:save':{
      if(!validString(p.markdown,200000)||p.id!==undefined&&!validString(p.id,100))throw new Error('Invalid skill document.');const result=await engine.skills.save(p.markdown,p.id as string|undefined,Number(p.revision));engine.notify();return result;
    }
    case 'skills:install':if(!validString(p.id,100)||typeof p.installed!=='boolean')throw new Error('Invalid skill status.');await engine.skills.install(p.id,p.installed);engine.notify();return true;
    case 'skills:delete':if(!validString(p.id,100))throw new Error('Skill ID required.');await engine.skills.delete(p.id);engine.notify();return true;
    case 'skills:import':{
      const selection=await dialog.showOpenDialog(win,{title:'Import skill Markdown',properties:['openFile'],filters:[{name:'Skill Markdown',extensions:['md']}]});
      const file=selection.filePaths[0];if(selection.canceled||!file)return null;if(statSync(file).size>200000)throw new Error('Skill Markdown must be at most 200 KB.');return skillDocument(readFileSync(file,'utf8'));
    }
    case 'skills:export':{
      if(!validString(p.id,100))throw new Error('Skill ID required.');const document=engine.skills.document(p.id),selection=await dialog.showSaveDialog(win,{title:'Export skill Markdown',defaultPath:`${document.name}.md`,filters:[{name:'Skill Markdown',extensions:['md']}]});
      if(selection.canceled||!selection.filePath)return false;writeFileSync(selection.filePath,document.markdown,'utf8');return true;
    }
    case "chat:undo":{
      const item=bot();if(!validString(p.entryId,100)||!p.entryId)throw new Error("Query ID required.");
      const draft=await engine.undo(item.id,p.entryId);
      return {text:draft.text,attachment:draft.attachment?cacheAttachment(item.id,draft.attachment):null} satisfies ChatDraft;
    }
    case "chat:edit-draft":{
      const item=bot();if(!validString(p.entryId,100)||!p.entryId)throw new Error("Query ID required.");
      return engine.queryEditDraft(item.id,p.entryId);
    }
    case "chat:edit":{
      const item=bot();if(!validString(p.entryId,100)||!p.entryId)throw new Error("Query ID required.");
      if(!validString(p.text,12000))throw new Error("Queries must be at most 12,000 characters.");
      const edited=await engine.editQuery(item.id,p.entryId,p.text);void edited.run.catch(chatFailure);publish();return true;
    }
    case "chat:compact":await engine.compact(bot().id);return true;
    case "chat:clear":{
      const item=bot();await engine.clear(item.id);
      for(const [id,value] of attachments)if(value.botId===item.id)removeAttachment(id);
      return true;
    }
    case "chat:stop":{
      const item=bot();if(isDocfoo(item.id)&&engine.docfoo.maintenance&&!await confirmDocfooStop())return false;
      engine.stop(item.id);return true;
    }
    case 'docfoo:install':void engine.docfoo.install().catch(e=>emit('app:warning',redactSecrets(error(e))));return true;
    case 'docfoo:check-update':await engine.docfoo.checkUpdate();return true;
    case 'docfoo:scan-mode':await engine.docfoo.setScanParallel(p.parallel);return true;
    case 'docfoo:decision-state':return engine.docfooDecisions.status();
    case 'docfoo:decision-refresh':return engine.docfooDecisions.refresh();
    case 'docfoo:decision-model':{
      engine.docfooDecisions.validate(p.model);
      const model=p.model;
      await store.transaction(()=>{store.data.docfoo!.decisionModel=model;});return true;
    }
    case 'docfoo:models':await engine.docfoo.chooseModels(p.answer,p.reader,p.answerThinking,p.readerThinking);return true;
    case 'docfoo:collection':return engine.docfoo.createCollection(p.name);
    case 'docfoo:refresh':await engine.docfoo.refresh();return true;
    case 'docfoo:library':return engine.docfoo.library();
    case 'docfoo:document':{if(!validString(p.path,1000))throw new Error('Invalid DocFoo document.');return engine.docfoo.document(p.path);}
    case 'docfoo:document-image':{if(!validString(p.file,1000)||!validString(p.path,1000)||p.documentId!==undefined&&!validString(p.documentId,100))throw new Error('Invalid DocFoo document image.');return engine.docfoo.documentImage(p.file,p.path,p.documentId);}
    case 'docfoo:document-link':{
      if(!validString(p.documentId,100)||!validString(p.href,2000))throw new Error('Invalid DocFoo document link.');
      const target=await engine.docfoo.documentLink(p.documentId,p.href);
      if(target.kind!=='file')return target;
      const failure=await shell.openPath(target.file);if(failure)throw new Error(failure);return {kind:'opened'};
    }
    case 'docfoo:notes':return engine.docfoo.notes.state(p.documentId);
    case 'docfoo:note-save':return engine.docfoo.notes.save(p.documentId,p.note);
    case 'docfoo:note-delete':return engine.docfoo.notes.remove(p.documentId,p.noteId,p.version);
    case 'docfoo:note-images-inspect':return engine.docfoo.notes.inspectImages(p.documentId,p.files);
    case 'docfoo:note-image':return engine.docfoo.notes.image(p.documentId,p.noteId,p.path);
    case 'docfoo:comments':return engine.docfoo.comments.state(p.documentId);
    case 'docfoo:comments-collections':return engine.docfoo.studyCollections(p.documentId);
    case 'docfoo:comments-scope':return engine.docfoo.comments.selectScope(p.documentId,p.scope);
    case 'docfoo:comment-save':return engine.docfoo.comments.save(p.documentId,p.comment);
    case 'docfoo:comment-delete':return engine.docfoo.comments.remove(p.documentId,p.commentId);
    case 'docfoo:comment-read':return engine.docfoo.comments.markRead(p.documentId,p.commentId);
    case 'docfoo:comments-send':return engine.docfoo.comments.send(p.documentId);
    case 'docfoo:comments-stop':engine.docfoo.comments.cancel(p.documentId);return true;
    case 'docfoo:reveal':{const failure=await shell.openPath(engine.docfoo.folder(p.scope));if(failure)throw new Error(failure);return true;}
    case 'docfoo:graph':await engine.docfoo.selectGraph(p.scope);return true;
    case 'docfoo:prepare':void engine.docfoo.prepareCollection(p.scope).catch(e=>emit('app:warning',redactSecrets(error(e))));return true;
    case 'docfoo:import':{
      if(p.kind!=='resource'&&p.kind!=='kg')throw new Error('Choose a collection or graph ZIP.');
      const pick=await dialog.showOpenDialog(win,{title:p.kind==='kg'?'Import DocFoo graph':'Import DocFoo collection',properties:['openFile'],filters:[{name:'DocFoo ZIP',extensions:['zip']}]});
      if(pick.canceled||!pick.filePaths.length)return false;
      return {scope:await engine.docfoo.importArchive(pick.filePaths[0]!,p.kind)};
    }
    case 'docfoo:scan':{
      const pick=await dialog.showOpenDialog(win,{title:'Add documents to your DocFoo collection',properties:['openFile','multiSelections'],filters:[{name:'PDF or image',extensions:['pdf','png','jpg','jpeg','webp','bmp','tif','tiff']}]});
      if(pick.canceled||!pick.filePaths.length)return false;
      void engine.docfoo.readDocuments(pick.filePaths,p.scope).catch(e=>emit('app:warning',redactSecrets(error(e))));return true;
    }
    case 'docfoo:cancel':{
      if(p.id!==undefined&&!validString(p.id,100))throw new Error('Invalid DocFoo job.');
      if(engine.docfoo.maintenance&&(!p.id||engine.docfoo.maintenance.id===p.id)&&!await confirmDocfooStop())return false;
      engine.docfoo.cancel(p.id as string|undefined);return true;
    }
    case 'docfoo:replay':{
      if(!validString(p.queryId,100))throw new Error('Invalid DocFoo replay.');
      return engine.docfoo.replay(p.queryId);
    }
    case 'docfoo:source':{
      if(!validString(p.queryId,100)||!Number.isSafeInteger(p.index))throw new Error('Invalid DocFoo citation.');
      return engine.docfoo.source(p.queryId,Number(p.index));
    }
    case 'docfoo:image':{
      if(!validString(p.queryId,100)||!validString(p.path,1000)||p.citationIndex!==undefined&&!Number.isSafeInteger(p.citationIndex))throw new Error('Invalid DocFoo figure.');
      return engine.docfoo.image(p.queryId,p.path,p.citationIndex as number|undefined);
    }
    case "qna:respond":{
      if(!validString(p.id,200)||!p.id)throw new Error("Question batch ID required.");
      assertBotControl(bot().id); return engine.qna.respond(bot().id,p.id,p.answers);
    }
    case "qna:cancel":{
      if(!validString(p.id,200)||!p.id)throw new Error("Question batch ID required.");
      assertBotControl(bot().id); return engine.qna.cancel(bot().id,p.id);
    }
    case 'task:cancel':{
      if(!validString(p.id,100)||!p.id)throw new Error('Task ID required.');
      const viewer=bot();if(viewer.id!==store.data.activeBotId)throw new Error('Select this bot before cancelling a task.');
      return engine.cancelTask(viewer.id,p.id);
    }
    case "model:set":{if(!validString(p.key,200))throw new Error("Invalid model.");await engine.setModel(bot().id,p.key);return true;}
    case "thinking:set":{if(!validString(p.level,30))throw new Error("Invalid level.");await engine.setThinking(bot().id,p.level);return true;}
    case "routine:add":{
      const item=bot();assertBotControl(item.id);if(!validString(p.name,100)||!validString(p.prompt,12000))throw new Error("Invalid routine.");
      const schedule=obj(p.schedule);if(schedule.kind!=="interval"&&schedule.kind!=="daily")throw new Error("Invalid schedule.");
      const input=schedule.kind==="interval"?{kind:"interval" as const,minutes:Number(schedule.minutes)}:{kind:"daily" as const,time:String(schedule.time),timezone:String(schedule.timezone)};
      return scheduler.add({botId:item.id,name:p.name,prompt:p.prompt,schedule:input});
    }
    case "routine:update":{
      if(!validString(p.id,100))throw new Error("Routine ID required.");assertBotControl(store.routine(p.id).botId);const changes:Partial<Pick<Routine,"name"|"prompt"|"schedule"|"enabled">>={};
      if(p.name!==undefined){if(!validString(p.name,100))throw new Error("Invalid name.");changes.name=p.name;}
      if(p.prompt!==undefined){if(!validString(p.prompt,12000))throw new Error("Invalid prompt.");changes.prompt=p.prompt;}
      if(typeof p.enabled==="boolean")changes.enabled=p.enabled;
      if(p.schedule){const s=obj(p.schedule);changes.schedule=s.kind==="interval"?{kind:"interval",minutes:Number(s.minutes)}:{kind:"daily",time:String(s.time),timezone:String(s.timezone)};}
      await scheduler.update(p.id,changes);return true;
    }
    case "routine:remove":if(!validString(p.id,100))throw new Error("Invalid routine.");assertBotControl(store.routine(p.id).botId);await scheduler.remove(p.id);return true;
    case "approval:respond":{
      if(!validString(p.id,100))throw new Error("Invalid approval.");
      const decision=p.decision===undefined?(p.approved===true?'allow':'deny'):p.decision;
      if(!approvalDecision(decision))throw new Error('Invalid approval choice.');
      const pending=store.data.approvals.find(a=>a.id===p.id);
      if(pending)assertBotControl(pending.botId);
      if(pending?.status==="interrupted"){
        if(decision!=='allow'&&decision!=='deny')throw new Error('Re-evaluate an interrupted task before granting any new permissions.');
        if(Date.now()>=pending.expiresAt){await store.transaction(() => { pending.status='expired'; });throw new Error("Approval expired.");}
        await store.transaction(() => { pending.status='denied'; });
        if(decision==='allow')void engine.run(pending.botId,`A prior '${pending.tool}' request was interrupted by app restart. Original action summary: ${pending.description}. Re-evaluate the current context before doing anything; if context is missing, ask the user. If the action remains necessary, request a NEW approval. Never replay the earlier tool call blindly.`,undefined,undefined,undefined,null).catch(e=>emit("app:warning",error(e)));
        publish();return true;
      }
      return engine.approvals.respond(p.id,decision);
    }
    case "browser:close":engine.closeBrowser(bot().id);return true;
    case "browser:show":engine.showBrowser(p.visible===false?null:bot().id);return true;
    case "browser:layout":{
      const x=Number(p.x),y=Number(p.y),width=Number(p.width),height=Number(p.height);
      if([x,y,width,height].every(Number.isFinite))engine.setBrowserBounds({x,y,width,height},p.preview===true);return true;
    }
    case "browser:navigate":{
      if(!validString(p.url,2000))throw new Error("Invalid URL or file path.");
      const b=engine.browser(bot().id),address=browserAddress(p.url,bot().workspace);
      const url=address.kind==='url'?address.url:await b.localFiles!.authorize(address);
      b.navigate(url);return true;
    }
    case "browser:back":engine.browser(bot().id).back();return true;
    case "browser:forward":engine.browser(bot().id).forward();return true;
    case "browser:reload":engine.browser(bot().id).reload();return true;
    case "browser:pause":engine.browser(bot().id).setAgentPaused(p.value===true);return true;
    case "browser:private":engine.browser(bot().id).setPrivate(engine.browser(bot().id).getActiveId(),p.value===true);return true;
    case 'browser:tab-new':{
      if(engine.browser(bot().id).createTab()===-1)throw new Error('At most 8 browser tabs can be open.');return true;
    }
    case 'browser:tab-switch':
    case 'browser:tab-close':{
      const item=bot(),b=engine.browser(item.id);
      if(!Number.isSafeInteger(p.tabId)||!b.getTabs().some(tab=>tab.id===p.tabId))throw new Error('Browser tab is no longer open.');
      if(name==='browser:tab-close'){
        if(engine.isBusy(item.id))throw new Error('Stop this bot and wait for it to finish before closing its browser tab.');
        b.closeTab(p.tabId as number);
      }else b.switchTab(p.tabId as number);
      return true;
    }
    case 'browser:annotation-mode':{
      const {browser,tabId,documentId}=annotationRequest();await browser.setAnnotationMode(tabId,documentId,p.enabled===true);return true;
    }
    case 'browser:annotation-save':{
      const {browser,tabId,documentId}=annotationRequest();await browser.saveAnnotation(tabId,documentId,p.comment,p.id);return true;
    }
    case 'browser:annotation-remove':{
      const {browser,tabId,documentId}=annotationRequest();await browser.removeAnnotation(tabId,documentId,p.id);return true;
    }
    case 'browser:annotation-parent':{
      const {browser,tabId,documentId}=annotationRequest();await browser.selectAnnotationParent(tabId,documentId,p.index as number);return true;
    }
    case 'browser:annotations-send':{
      const item=bot(),{browser,tabId,documentId}=annotationRequest();
      if(engine.isBusy(item.id))throw new Error('Wait for this bot to finish before sending comments.');
      const batch=await browser.annotationBatch(tabId,documentId);
      if(item.id!==store.data.activeBotId||engine.isBusy(item.id))throw new Error('Bot changed or became busy. Your comments are still saved.');
      const task=engine.collaboration.task(item.id);
      const unsubscribe=engine.observeTasks(event=>{
        if(event.botId!==item.id||event.rootId!==task.root.id||event.taskId!==task.id)return;
        if(event.type==='activity')browser.annotationProgress(tabId,batch,{activity:redactSecrets(event.activity??'Working on your comments…')});
        if(event.type==='response'&&event.response)browser.annotationProgress(tabId,batch,{reply:redactSecrets(event.response.text).slice(0,32000)});
      });
      browser.annotationSubmitting(tabId,batch,task.root.id,task.id);
      let run:Promise<string>;
      try{run=engine.run(item.id,batch.prompt,undefined,task,undefined,batch.memoryInput);}
      catch(failure){unsubscribe();engine.collaboration.finish(task);browser.annotationSettled(tabId,batch,false,{error:redactSecrets(error(failure)).slice(0,600)});throw failure;}
      void run.then(answer=>browser.annotationSettled(tabId,batch,true,{reply:redactSecrets(answer).slice(0,32000)}),failure=>{
        browser.annotationSettled(tabId,batch,false,{stopped:task.controller.signal.aborted,error:task.denied?'You chose not to allow this change. Your comments are saved.':redactSecrets(error(failure)).slice(0,600)});
        chatFailure(failure);
      }).finally(unsubscribe).catch(failure=>chatFailure(failure));
      return true;
    }
    case 'composio:configure':{
      if(!engine.canBackup())throw new Error('Wait for bots and plugin work to finish before changing the Composio connection.');
      await composio.configureKey(p.key);return true;
    }
    case "composio:catalog":{
      if(!validString(p.query,100)||p.cursor!==undefined&&!validString(p.cursor,2000)||p.category!==undefined&&!validString(p.category,80))throw new Error("Invalid search.");
      return composio.searchCatalog(p.query,p.cursor as string|undefined,p.category as string|undefined);
    }
    case "composio:accounts":return composio.accounts();
    case "composio:tools":{
      if(!validString(p.toolkit,100))throw new Error("Invalid toolkit.");return composio.tools(p.toolkit);
    }
    case "composio:connect":{
      if(!validString(p.toolkit,100)||p.alias!==undefined&&!validString(p.alias,70))throw new Error("Invalid connection request.");
      return composio.connect(p.toolkit,undefined,p.alias as string|undefined);
    }
    case "composio:grant":{
      if(!validString(p.botId,100)||!validString(p.toolkit,100)||!validString(p.accountId,120)||!Array.isArray(p.tools)||p.tools.some(v=>!validString(v,180)))throw new Error("Invalid grant.");
      return composio.grant(p.botId,p.toolkit,p.accountId,p.tools as string[]);
    }
    case "composio:revoke":{
      if(!validString(p.grantId,100))throw new Error("Invalid grant.");await composio.revokeGrant(p.grantId);return true;
    }
    case "composio:disconnect":{
      if(!validString(p.accountId,120))throw new Error("Invalid account.");await composio.disconnect(p.accountId);return true;
    }
    case 'settings:research':{
      const value=parseResearchSettings(raw);if(!value)throw new Error('Invalid research settings.');
      await store.transaction(() => { store.data.research=value; });return true;
    }
    case 'settings:speech-hotkey':{
      const hotkey=parseSpeechHotkey(raw);if(!hotkey)throw new Error('Invalid or reserved speech shortcut.');
      await store.transaction(() => { store.data.speech={...speechSettings(store.data.speech),hotkey}; });return true;
    }
    case 'settings:speech':{
      await store.transaction(() => {
        const value=parseSpeechSettings({...p,hotkey:p.hotkey===undefined?speechSettings(store.data.speech).hotkey:p.hotkey});
        if(!value)throw new Error('Invalid speech model or shortcut.');
        store.data.speech=value;
      });return true;
    }
    case "settings:resources":{
      const value=validateResources(p);await store.transaction(() => { store.data.resources=value; });engine.sweep();return true;
    }
    case 'settings:compaction':{
      const value=parseCompactionSettings(raw);if(!value)throw new Error('Choose a compaction threshold: 58K, 116K, 232K, 464K or 928K.');
      await store.transaction(()=>{store.data.compaction=value;});return true;
    }
    case "settings:appearance":{
      const appearance=await store.setAppearance(raw);
      win.setBackgroundColor(APPEARANCE_CANVAS[appearance.theme]);
      return true;
    }
    case "settings:append-prompt":{
      if(!validString(p.text,12000))throw new Error("Append prompt must be at most 12,000 characters.");
      const text=p.text;await store.transaction(() => { store.data.futureBotAppendPrompt=text; });return true;
    }
    case 'credentials:retry':if(auth.busy)throw new Error('Finish the provider login first.');await engine.recoverCredentials();return true;
    case 'credentials:reconnect':{
      if(auth.busy)throw new Error('Finish the provider login first.');
      if(!await dialogRequests.request({title:'Archive locked credentials and reconnect?',message:'The unreadable encrypted file will be kept as a separate recovery copy. This computer will start with no saved provider connections; reconnect them afterward. No original recovery data will be overwritten.',confirmLabel:'Archive and reconnect'}))return false;
      if(auth.busy)throw new Error('Finish the provider login first.');await engine.recoverCredentials(true);return true;
    }
    case "auth:providers":return auth.providers();
    case "auth:login":{
      if(!validString(p.providerId,100)||(p.type!=="api_key"&&p.type!=="oauth")||p.loginId!==undefined&&(!validString(p.loginId,100)||!p.loginId))throw new Error("Invalid login.");
      const result=await auth.login(p.providerId,p.type,p.loginId as string|undefined);if(result.ok)await engine.refreshModels();return result;
    }
    case "auth:answer":if(!validString(p.id,100)||!validString(p.value,10000))throw new Error("Invalid answer.");auth.respond(p.id,p.value);return true;
    case "auth:cancel":if(p.loginId!==undefined&&(!validString(p.loginId,100)||!p.loginId))throw new Error('Invalid login cancellation.');auth.cancel(p.loginId as string|undefined);return true;
    case "auth:logout":if(!validString(p.providerId,100))throw new Error("Invalid provider.");{const result=await auth.logout(p.providerId);if(result.ok)await engine.refreshModels();return result;}
    case "data:reveal":await shell.openPath(app.getPath("userData"));return true;
    default:throw new Error("Unknown action.");
  }
}
async function confirmDocfooStop():Promise<boolean>{
  const installing=engine.docfoo.installing;
  if(engine.docfoo.maintenance?.kind==='import')return dialogRequests.request({title:'Stop this import?',message:'An unfinished import will be discarded. Anything already saved will be kept. Existing collections and graphs will not be removed.',cancelLabel:'Keep importing',confirmLabel:'Stop import',danger:true});
  return dialogRequests.request({title:installing?'Cancel DocFoo installation?':'Stop preparing your documents?',message:(installing?'You can retry installation in DocFoo’s space. Your saved documents will not be removed.':'Your saved documents will be kept, but reading or preparation may need to be completed before you can ask questions.')+' Work will not be restarted automatically.',cancelLabel:installing?'Keep installing':'Keep working',confirmLabel:installing?'Cancel installation':'Stop',danger:true});
}
async function clearBotBrowser(id:string):Promise<void>{
  if(isDocfoo(id))return;
  const partition=session.fromPartition(`persist:pikins-${id}`);
  await partition.clearStorageData();await partition.clearAuthCache();
  await partition.closeAllConnections();await partition.clearCache().catch(()=>{});
}
function confirmKoofrRestore(summary:Parameters<typeof restoreWarning>[0]):Promise<boolean>{
  return dialogRequests.request({title:'Erase current data and restore?',message:restoreWarning(summary),confirmLabel:'Erase current data and restore',cancelLabel:'Cancel',danger:true});
}
async function launch():Promise<void>{
  const root=app.getPath('userData');
  declareProfileCompatibility(root);
  if(recoverRestore(root)){
    try{await finishRestore(root,clearBotBrowser);}catch{throw new Error('Restored data and its recovery copy are safe, but old bot browser sign-ins could not be cleared. Restart PiKins to retry cleanup before using the restored bots.');}
  }
  for(const name of ['.koofr-work','.koofr-restore-work']){
    const staleWork=path.join(root,name);
    if(existsSync(staleWork)&&!lstatSync(staleWork).isSymbolicLink())try{rmSync(staleWork,{recursive:true,force:true});}catch{}
  }
  store=new Store(root);
  win=startupWindow??new BrowserWindow({width:1440,height:900,minWidth:900,minHeight:590,frame:false,icon:appIcon,backgroundColor:APPEARANCE_CANVAS[store.data.appearance.theme],autoHideMenuBar:true,webPreferences:{preload:path.join(dirname,"../preload/preload.cjs"),contextIsolation:true,sandbox:true,nodeIntegration:false,webSecurity:true,backgroundThrottling:!uiSmoke}});
  win.removeMenu();
  win.setBackgroundColor(APPEARANCE_CANVAS[store.data.appearance.theme]);win.webContents.setBackgroundThrottling(!uiSmoke);
  appTray=new AppTray(win,appIcon,{
    immediateExit:()=>backupRestarting||appUpdateQuitting,
    blocked:()=>pendingUpdateCancellation?undefined:!launchReady?'PiKins is starting. Wait for setup to finish before quitting.':appUpdateRestarting&&!engine?.closing?'Preparing the verified update. PiKins will restart automatically.':koofr?.busy?'Wait for the Koofr operation to finish before quitting PiKins.':undefined,
    confirm:async()=>{if(pendingUpdateCancellation){await pendingUpdateCancellation();pendingUpdateCancellation=undefined;}if(!engine.docfoo.maintenance)return true;showMainWindow();return confirmDocfooStop();},
    shutdown:async()=>{scheduler.stop();auth.cancel();speech.cancelAll();speechInput.release();dialogRequests.cancelAll();const results=await Promise.allSettled([telegram.dispose(),engine.dispose()]);const failures=results.filter((result):result is PromiseRejectedResult=>result.status==='rejected');if(failures.length)throw new AggregateError(failures.map(result=>result.reason),`Shutdown failed; retry Quit. ${failures.map(result=>error(result.reason)).join(' · ')}`);},
    warning:message=>emit('app:warning',message),
  });
  const rendererLost=()=>{dialogRequests.cancelAll();auth?.cancel();};
  win.webContents.on('render-process-gone',rendererLost);win.webContents.on('destroyed',rendererLost);
  win.webContents.on('did-start-navigation',(_event,_url,inPlace,isMainFrame)=>{if(isMainFrame&&!inPlace)rendererLost();});
  win.on("maximize",publishWindowState);win.on("unmaximize",publishWindowState);
  win.webContents.setWindowOpenHandler(()=>({action:"deny"}));win.webContents.on("will-navigate",e=>e.preventDefault());
  ipcMain.removeHandler('app:action');
  ipcMain.handle("app:action",async(event,name:unknown,payload:unknown)=>{if(event.sender!==win.webContents)throw new Error("Unauthorized renderer.");if(!validString(name,60))throw new Error("Invalid action.");try {const result=await action(name,payload);publish();return result;}catch(e){resyncAfterFailure();throw new Error(error(e));}});
  engine=new Engine(store,win,app.getPath("userData"),smoke?path.join(app.getPath('userData'),'docfoo-home'):undefined);engine.onChange=publish;
  permissionNotifications = new PermissionNotifications({
    background: () => permissionNotificationBackground(win),
    supported: () => !smoke && Notification.isSupported(),
    botName: id => store.data.bots.find(bot => bot.id === id)?.name,
    create: (title, body) => new Notification({ title, body, icon: appIcon }),
    open: async botId => { showMainWindow(); await action('activate', { botId }); publish(); },
    error: failure => console.warn('Permission notification:', redactSecrets(error(failure))),
  });
  engine.approvals.onPending = approval => permissionNotifications?.pending(approval);
  qnaNotifications = new QnaNotifications({
    background: () => permissionNotificationBackground(win),
    supported: () => !smoke && Notification.isSupported(),
    botName: id => store.data.bots.find(bot => bot.id === id)?.name,
    create: (title, body) => new Notification({ title, body, icon: appIcon }),
    open: async botId => { showMainWindow(); await action('activate', { botId }); publish(); },
    error: failure => console.warn('Questions notification:', redactSecrets(error(failure))),
  });
  const questionsChanged = engine.qna.onChange;
  engine.qna.onChange = () => { qnaNotifications?.sync(store.data.bots.flatMap(bot => engine.qna.pendingFor(bot.id))); questionsChanged(); };
  engine.qna.onPending = batch => qnaNotifications?.pending(batch);
  marimoViewer=new MarimoViewer(win,engine.marimo,options=>dialogRequests.request(options));
  speech=new SpeechService(()=>speechSettings(store.data.speech),()=>speechCredential(engine.getRuntime()),path.join(root,'speech-models.json'));
  speechInput=new SpeechInput(win,()=>speechSettings(store.data.speech),shortcut=>emit('speech:shortcut',shortcut),pathToFileURL(path.join(dirname,'../renderer/index.html')).href);
  const appShortcuts = new AppShortcutInput(win, shortcut => emit('app:shortcut', shortcut));
  engine.onUserBrowserKey=(event,input)=>{appShortcuts.key(event,input);speechInput.key(event,input);};
  win.webContents.on('render-process-gone',()=>speech.cancelAll());
  engine.onBrowserPreviewClick=botId=>emit("app:browser-preview-click",botId);
  engine.onBrowserLaunch=botId=>{publish();emit("app:browser-launch",botId);};
  engine.onAlert=(title,body)=>{resyncAfterFailure();notify(title,body);emit("app:warning",`${title}: ${body}`);};
  composio=new ComposioService(store,engine.approvals,{openExternal:async url=>{await shell.openExternal(url);},deferEnvironment:true,keyStore:new ComposioSecret(root,{
    available:()=>safeStorage.isEncryptionAvailable()&&!(process.platform==='linux'&&safeStorage.getSelectedStorageBackend()==='basic_text'),
    encrypt:value=>safeStorage.encryptString(value),decrypt:value=>safeStorage.decryptString(value),
  })});
  composio.onChange=()=>engine.notify();
  composio.onAlert=message=>{notify("Composio",message);emit("app:warning",message);};
  engine.setComposio(composio);
  scheduler=new Scheduler(store,async(routine,signal)=>{
    if(!store.data.bots.some(b=>b.id===routine.botId))return "Bot no longer exists.";
    try{return await engine.run(routine.botId,scheduledPrompt(routine),undefined,undefined,signal,null);}
    catch(e){if(!signal.aborted)notify(`Routine failed: ${routine.name}`,error(e));throw e;}
  },publish);scheduler.onError=e=>engine.onAlert('Scheduler',redactSecrets(error(e)));engine.setScheduler(scheduler);
  if(startupSmoke){const {holdOptionalInitialization}=await import('./smoke/startup-smoke.js');startupFixture=holdOptionalInitialization(engine);}
  await engine.init();
  telegram=createTelegram(root,engine,store,{
    available:()=>safeStorage.isEncryptionAvailable()&&!(process.platform==='linux'&&safeStorage.getSelectedStorageBackend()==='basic_text'),
    encrypt:value=>safeStorage.encryptString(value),decrypt:value=>safeStorage.decryptString(value),
  });
  telegram.start();
  auth=new AuthController(()=>engine.getRuntime(),{sendPrompt:prompt=>emit("auth:prompt",prompt),sendEvent:event=>emit("auth:event",event),openExternal:url=>{if(/^https?:\/\//i.test(url))void shell.openExternal(url);}});
  koofr=new KoofrBackup(root,{
    available:()=>safeStorage.isEncryptionAvailable()&&!(process.platform==='linux'&&safeStorage.getSelectedStorageBackend()==='basic_text'),
    encrypt:value=>safeStorage.encryptString(value),decrypt:value=>safeStorage.decryptString(value)
  },{
    suspend:async()=>{
      if(activeStateActions>1||auth.busy||speech.busy||speechInput.recording||telegram.busy||!engine.canBackup())throw new Error('Wait for all bots, Telegram work, DocFoo, provider logins and settings changes to finish, and close Marimo notebooks/finish installs before Backup or Restore.');
      const resumeTelegram=telegram.suspend();
      const release=()=>{if(backupRestarting)return;backupView=null;engine.setBackupLock(false);scheduler.start();resumeTelegram();publish();};
      scheduler.stop();
      try{engine.setBackupLock(true);await store.save();await store.flush();backupView=structuredClone(engine.snapshot());return release;}
      catch(error){release();throw error;}
    },
    confirm:confirmKoofrRestore,
    shutdown:async()=>{await telegram.dispose();await engine.shutdownForRestore();},
    browserIds:()=>{
      const ids=store.data.bots.map(bot=>bot.id),partitions=path.join(root,'Partitions');
      if(existsSync(partitions))for(const name of readdirSync(partitions)){const id=name.replace(/^pikins-/,'');if(name.startsWith('pikins-')&&validBotId(id))ids.push(id);}
      return ids;
    },
    clearBrowser:clearBotBrowser,
    restart:()=>{backupRestarting=true;setTimeout(()=>{app.relaunch();app.exit(0);},400);}
  });
  const updateDirectory=realpathSync(path.dirname(process.execPath));
  const updateMode=app.isPackaged&&!smoke&&process.platform==='win32'&&process.arch==='x64'?(existsSync(path.join(updateDirectory,'Uninstall PiKins.exe'))?'installed':'portable'):'unsupported';
  appUpdater=new AppUpdater({
    version:app.getVersion(),mode:updateMode,
    release:signal=>latestAppRelease(updateMode,signal),
    prepare:(release,signal,progress)=>prepareAppUpdate({directory:updateDirectory,profile:root,mode:updateMode,template:path.join(dirname,'app-update-worker.ps1')},release,signal,progress),
    changed:state=>emit('app:release-update',state),
    restart:async prepared=>{
      if(koofr?.busy||backupRestarting||activeStateActions>0||auth.busy||speech.busy||speechInput.recording||telegram.busy||!engine.canBackup())return false;
      appUpdateRestarting=true;scheduler.stop();const resumeTelegram=telegram.suspend();engine.setBackupLock(true);
      let armed:Awaited<ReturnType<typeof armAppUpdate>>|undefined;
      try{
        await store.flush();armed=await armAppUpdate(prepared as PreparedInstall);
        await engine.shutdownForUpdate();await telegram.dispose().catch(()=>{});speech.cancelAll();speechInput.release();dialogRequests.cancelAll();
        appUpdateQuitting=true;app.quit();return true;
      }catch(error){
        if(armed)try{await armed.cancel();}catch(cancelError){pendingUpdateCancellation=armed.cancel;throw new AggregateError([error,cancelError],`Update cancellation could not be verified. New work is blocked; retry Quit to cancel safely. ${redactSecrets(error instanceof Error?error.message:String(error))}`);}
        appUpdateRestarting=false;if(!engine.closing){engine.setBackupLock(false);scheduler.start();resumeTelegram();}throw error;
      }
    }
  });
  const previousUpdateError=await previousAppUpdateError(root);if(previousUpdateError)appUpdater.reportError(previousUpdateError);
  if(engine.docfoo.installed)void engine.docfoo.refresh().catch(()=>{});
  win.on("closed",()=>{permissionNotifications?.dispose();qnaNotifications?.dispose();appTray?.dispose();appUpdater.dispose();void telegram.dispose();speech.cancelAll();speechInput.release();scheduler.stop();void engine.dispose().catch(error=>console.error('Shutdown:',error));});
  win.webContents.on("did-finish-load",()=>{publishWindowState();publish();void engine.activate(store.data.activeBotId).catch(chatFailure);
    if(store.data.docfoo?.migrationNotice){emit('app:warning',store.data.docfoo.migrationNotice);store.background(() => {delete store.data.docfoo!.migrationNotice;});}
    if(smoke)setTimeout(()=>{void (async()=>{
      if(startupSmoke){
        const result=await startupFixture!.finish(win,root);await telegram.dispose();scheduler.stop();await engine.dispose();
        console.log('PIKINS_STARTUP_READY',JSON.stringify(result));app.exit(Object.values(result).every(value=>value===true)?0:1);return;
      }
      if(readingSmoke){
        win.show();win.focus();win.webContents.focus();
        const {prepareReadingControlsSmoke}=await import('./smoke/ui-reading-controls-smoke.js');await prepareReadingControlsSmoke(engine,store);
        const {appearanceUiSmoke}=await import('./smoke/ui-appearance-smoke.js');
        const result=await appearanceUiSmoke(engine,store,win,{publish:view=>emit('app:view',view),shot:async name=>{try{const file=path.join(app.getPath('userData'),`${name}.png`);let image=await win.capturePage();if(image.isEmpty())image=await win.webContents.capturePage();if(!image.isEmpty()){writeFileSync(file,image.toPNG());console.log('PIKINS_READING_SHOT',file);}}catch{}}});
        console.log('PIKINS_READING_READY',JSON.stringify(result));app.exit(Object.values(result).every(Boolean)?0:1);return;
      }
      if(browserWorkspaceSmoke){
        const {browserWorkspaceUiSmoke}=await import('./smoke/ui-browser-workspace-smoke.js');
        const result=await browserWorkspaceUiSmoke(engine,store,win,root,{action,publish:view=>emit('app:view',view)});
        console.log('PIKINS_BROWSER_WORKSPACE_READY',JSON.stringify(result));
        await telegram.dispose();scheduler.stop();await engine.dispose();app.exit(Object.values(result).every(value=>value===true)?0:1);return;
      }
      if(chiefSmoke){
        const {chiefUiSmoke}=await import('./smoke/ui-chief-smoke.js');const result=await chiefUiSmoke(engine,store,win,{action,publish:view=>emit('app:view',view)});
        console.log('PIKINS_CHIEF_READY',JSON.stringify(result));app.exit(Object.values(result).every(Boolean)?0:1);return;
      }
      if(historySmoke){
        const {historyPagingUiSmoke}=await import('./smoke/ui-history-paging-smoke.js');
        const {historyUiSmoke}=await import('./smoke/ui-history-smoke.js');
        const hooks:Parameters<typeof historyPagingUiSmoke>[4]={action,publish:view=>emit('app:view',view)};
        const result={...await historyUiSmoke(engine,store,win,root,{...hooks,shot:async()=>{}}),...await historyPagingUiSmoke(engine,store,win,root,hooks)};
        const {uiSmokeChecksPassed}=await import('./smoke/ui-smoke-checks.js');
        console.log('PIKINS_HISTORY_READY',JSON.stringify(result));
        console.log('PIKINS_HISTORY_CHECK','disposing engine');await telegram.dispose();scheduler.stop();await engine.dispose();console.log('PIKINS_HISTORY_CHECK','engine disposed');app.exit(uiSmokeChecksPassed(result)?0:1);return;
      }
      if(telegramSmoke){
        const {telegramSmokeFixture,telegramUiSmoke}=await import('./smoke/telegram/ui-smoke.js');
        await telegram.dispose();const fixture=telegramSmokeFixture(root,engine,store);telegram=fixture.service;
        const result=await telegramUiSmoke(engine,store,win,root,fixture);await telegram.dispose();
        console.log('PIKINS_TELEGRAM_READY',JSON.stringify(result));app.exit(Object.values(result).every(Boolean)?0:1);return;
      }
      if(marimoSmoke){
        const {marimoUiSmoke}=await import('./smoke/ui-marimo-smoke.js');const result=await marimoUiSmoke(engine,store,win,root,{action,publish:view=>emit('app:view',view),notebookContents:()=>marimoViewer.webContents,notebookVisible:()=>marimoViewer.visible,live:process.env.PIKINS_MARIMO_LIVE_SMOKE==='1'});
        await engine.marimo.shutdown();console.log('PIKINS_MARIMO_READY',JSON.stringify(result));app.exit(result.marimo?0:1);return;
      }
      if(featureSmoke){
        const shot=async(name:string)=>{try{const file=path.join(app.getPath('userData'),`${name}.png`);let image=await win.capturePage();if(image.isEmpty())image=await win.webContents.capturePage();if(!image.isEmpty()){writeFileSync(file,image.toPNG());console.log('PIKINS_FEATURE_SHOT',file);}}catch{}};
        const {researchSpeechUiSmoke,speechUiFixture}=await import('./smoke/ui-research-speech-smoke.js'),fixture=speechUiFixture(store,root),originalSpeech=speech;
        let integrations:Awaited<ReturnType<typeof researchSpeechUiSmoke>>;
        try{speech=fixture.service;integrations=await researchSpeechUiSmoke(engine,store,win,fixture,{action,publish:view=>emit('app:view',view),shot});}finally{fixture.service.cancelAll();speech=originalSpeech;}
        const {featureUiSmoke}=await import('./smoke/ui-feature-smoke.js');const result={...integrations,...await featureUiSmoke(engine,store,win,root,{action,confirmRestore:confirmKoofrRestore,publish:view=>emit('app:view',view),shot},auth)};
        const {uiSmokeChecksPassed}=await import('./smoke/ui-smoke-checks.js');
        console.log('PIKINS_FEATURE_READY',JSON.stringify(result));app.exit(uiSmokeChecksPassed(result)?0:1);return;
      }
      if(docfooSmoke){
        const {docfooUiSmoke}=await import('./smoke/ui-docfoo-smoke.js');
        const result=await docfooUiSmoke(engine,store,win,app.getPath('userData'),{action,publish:view=>emit('app:view',view),shot:async name=>{try{await new Promise(resolve=>setTimeout(resolve,100));const file=path.join(app.getPath('userData'),`${name}.png`);let image=await win.capturePage();if(image.isEmpty())image=await win.webContents.capturePage();if(!image.isEmpty()){writeFileSync(file,image.toPNG());console.log('PIKINS_DOCFOO_SHOT',file);}}catch{}}});
        console.log('PIKINS_DOCFOO_READY',JSON.stringify(result));app.exit(result.docfoo?0:1);return;
      }
      const result=await win.webContents.executeJavaScript("document.getElementById('plugins').click();({title:document.title,bots:document.querySelectorAll('.bot-row').length,preload:typeof window.pikins,pluginsOpen:!document.getElementById('modal').classList.contains('hidden')&&document.querySelectorAll('.plugin-tabs button').length===3})") as {bots:number;preload:string;pluginsOpen:boolean};
      const chief=store.data.bots.find(b=>b.role==="chief")!;
      const chiefHost=await engine.getHost(chief.id),worker=createBot("Worker");await store.transaction(() => {store.data.bots.push(worker);});
      const workerHost=await engine.getHost(worker.id);
      const chiefTools=chiefHost.session.agent.state.tools.map(t=>t.name),workerTools=workerHost.session.agent.state.tools.map(t=>t.name);
      const appearanceBridge=await appearanceBridgeSmoke(win,store);
      const isolated=chiefHost.session!==workerHost.session && chiefHost.session.sessionId!==workerHost.session.sessionId;
      const roles=chiefTools.includes("delegate_to_bot")&&!chiefTools.includes("ask_chief")&&workerTools.includes("ask_chief")&&!workerTools.includes("delegate_to_bot")&&[chiefTools,workerTools].every(tools=>tools.includes("ask_bot")&&tools.includes("bot_status"));
      let routinesPaused=false,release=()=>{},started=()=>{};
      const waiting=new Promise<void>(resolve=>{release=resolve;}),began=new Promise<void>(resolve=>{started=resolve;});
      const calls:string[]=[],originalPrompt=workerHost.session.prompt;
      const pausedRoutine=await scheduler.add({botId:worker.id,name:"Pause fixture",prompt:"Do not run this fixture",schedule:{kind:"interval",minutes:2}});
      workerHost.session.prompt=async text=>{calls.push(text);if(text==="Routine pause fixture blocker"){started();await waiting;}};
      try{
        const blocker=engine.run(worker.id,"Routine pause fixture blocker");await began;
        await scheduler.tick(pausedRoutine.nextRunAt);
        const pause=workerHost.session.agent.state.tools.find(tool=>tool.name==="pause_routine");
        if(!pause)throw new Error("Routine pause tool is missing.");
        await pause.execute("smoke-pause",{routineId:pausedRoutine.id},new AbortController().signal,()=>{});
        release();await blocker;await engine.run(worker.id,"Routine pause fixture barrier");
        routinesPaused=!pausedRoutine.enabled&&calls.length===2&&!calls.some(text=>text.startsWith("[Scheduled routine:"));
      }finally{release();workerHost.session.prompt=originalPrompt;await scheduler.remove(pausedRoutine.id);}
      let pluginsVisible:boolean|undefined,officialLogo:boolean|undefined;
      if(composioSmoke){
        await win.webContents.executeJavaScript("document.querySelectorAll('.plugin-tabs button')[1].click();document.querySelector('.plugin-search input').value='hackernews';document.querySelector('.plugin-search button').click();");
        for(let i=0;i<40;i++){
          pluginsVisible=await win.webContents.executeJavaScript("Array.from(document.querySelectorAll('.plugin-card strong')).some(e=>e.textContent.toLowerCase().includes('hacker news')||e.textContent.toLowerCase().includes('hackernews'))") as boolean;
          if(pluginsVisible)break;await new Promise(resolve=>setTimeout(resolve,250));
        }
        if(pluginsVisible){
          officialLogo=await win.webContents.executeJavaScript("Array.from(document.querySelectorAll('.plugin-card')).some(card=>card.querySelector('strong')?.textContent.toLowerCase().replace(/\\s+/g,'').includes('hackernews')&&card.querySelector('.app-logo img')?.src.startsWith('https://logos.composio.dev/api/'))") as boolean;
          await win.webContents.executeJavaScript("Array.from(document.querySelectorAll('.plugin-card')).find(e=>e.querySelector('strong')?.textContent.toLowerCase().replace(/\\s+/g,'').includes('hackernews'))?.querySelector('button')?.click()");
          for(let i=0;i<40;i++){
            pluginsVisible=await win.webContents.executeJavaScript("document.querySelectorAll('.plugin-tool-row input[type=checkbox]').length>0") as boolean;
            if(pluginsVisible)break;await new Promise(resolve=>setTimeout(resolve,250));
          }
        }
      }
      let encrypted: boolean | null=null;
      if(safeStorage.isEncryptionAvailable()){
        const root=path.join(app.getPath("userData"),"secure-test"),credentials=new SecureCredentials(root);
        await credentials.modify("test-provider",async()=>({type:"api_key",key:"smoke-test-not-a-real-key"}));
        encrypted=!readFileSync(path.join(root,"credentials.dpapi")).includes("smoke-test-not-a-real-key")&&(await new SecureCredentials(root).read("test-provider"))?.type==="api_key";
      }
      const fixture=createServer((request,response)=>{
        if(request.url==="/set")response.setHeader("Set-Cookie","bot-session=chief; Path=/");
        response.setHeader("Content-Type","text/html");
        response.end(request.url==="/login"?"<input type='password' placeholder='password'>":"<h1>Browser fixture</h1>");
      });
      await new Promise<void>(resolve=>fixture.listen(0,"127.0.0.1",resolve));
      const port=(fixture.address() as {port:number}).port;
      try {
        const chiefBrowser=engine.browser(chief.id),workerBrowser=engine.browser(worker.id);
        await chiefBrowser.navigateAndWait(`http://127.0.0.1:${port}/set`);
        await workerBrowser.navigateAndWait(`http://127.0.0.1:${port}/login`);
        await new Promise(resolve=>setTimeout(resolve,250));
        const chiefCookies=await session.fromPartition(`persist:pikins-${chief.id}`).cookies.get({url:`http://127.0.0.1:${port}`});
        const workerCookies=await session.fromPartition(`persist:pikins-${worker.id}`).cookies.get({url:`http://127.0.0.1:${port}`});
        const browserIsolated=chiefCookies.some(c=>c.name==="bot-session")&&!workerCookies.some(c=>c.name==="bot-session");
        const shielded=workerBrowser.isPrivate();
        let live: {modelFound:boolean;replyMatched:boolean;delegationWorked:boolean;helpRouted:boolean;statusObserved:boolean;tokens:number}|undefined;
        if(liveSmoke){
          const selected=engine.snapshot().models.find(m=>m.provider==="opencode-go"&&m.key==="opencode-go/muse-spark-1.3-contributor");
          live={modelFound:!!selected,replyMatched:false,delegationWorked:false,helpRouted:false,statusObserved:false,tokens:0};
          if(selected){
            await engine.setModel(worker.id,selected.key);
            const observed=new Set<string>();const unsubscribe=workerHost.session.subscribe(event=>{if(event.type==="message_update")observed.add(engine.snapshot().views.find(v=>v.bot.id===worker.id)?.activity??"");});
            const turn=engine.run(worker.id,"Reply with only PI_KINS_OK. Do not call tools.");
            let timeoutHandle:ReturnType<typeof setTimeout>|undefined;
            const timeout=new Promise<string>((_resolve,reject)=>{timeoutHandle=setTimeout(()=>{engine.stop(worker.id);reject(new Error("Live model test timed out"));},90000);});
            const answer=await Promise.race([turn,timeout]);if(timeoutHandle)clearTimeout(timeoutHandle);
            live.replyMatched=answer.includes("PI_KINS_OK");live.statusObserved=observed.has("I am writing a reply…");unsubscribe();
            await engine.setModel(chief.id,selected.key);
            const delegate=chiefHost.session.agent.state.tools.find(tool=>tool.name==="delegate_to_bot");
            if(delegate){
              const task=engine.collaboration.task(chief.id);engine.collaboration.begin(task);
              let response;try{response=await delegate.execute("smoke-delegation",{botId:worker.id,task:"What is 2 + 2? Return only the answer."},new AbortController().signal,()=>{});}finally{engine.collaboration.finish(task);}
              const exchange=store.data.handoffs.filter(h=>h.fromId===chief.id&&h.toId===worker.id).at(-1)!;
              const deadline=Date.now()+90000;while(Date.now()<deadline&&(exchange.status==='pending'||exchange.status==='running'||exchange.reportStatus==='pending'||exchange.reportStatus==='delivering'))await new Promise(resolve=>setTimeout(resolve,100));
              live.delegationWorked=response.content.some(block=>block.type==="text"&&block.text.includes('Dispatched'))&&exchange.status==='done'&&exchange.answer.includes('4')&&exchange.reportStatus==='delivered';
            }
            const ask=workerHost.session.agent.state.tools.find(tool=>tool.name==="ask_chief");
            if(ask){
              const task=engine.collaboration.task(worker.id);engine.collaboration.begin(task);
              let response;try{response=await ask.execute("smoke-help",{question:"What is 3 + 4? Answer 7."},new AbortController().signal,()=>{});}finally{engine.collaboration.finish(task);}
              live.helpRouted=response.content.some(block=>block.type==="text"&&block.text.includes("7"))&&store.data.handoffs.some(h=>h.fromId===worker.id&&h.toId===chief.id&&h.status==="done");
            }
            live.tokens=engine.snapshot().views.find(v=>v.bot.id===worker.id)?.usage?.output??0;
          }
        }
        const project=path.join(app.getPath("userData"),"selected-project");mkdirSync(project,{recursive:true});
        const fixtureBot=createBot("Workspace fixture");await store.transaction(() => {store.data.bots.push(fixtureBot);});
        let workspaceRouted=false;
        try {
          const fixtureHost=await engine.getHost(fixtureBot.id);
          fixtureHost.session.sessionManager.appendMessage({role:"user",content:"Workspace routing smoke fixture",timestamp:Date.now()});
          fixtureHost.session.sessionManager.appendMessage({role:"assistant",content:[{type:"text",text:"Workspace routing fixture reply"}],api:"openai-completions",provider:"openai",model:"smoke-fixture",usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}},stopReason:"stop",timestamp:Date.now()});
          const priorSessionFile=fixtureHost.session.sessionFile;
          await store.transaction(() => {fixtureBot.workspace=project;});engine.resetBot(fixtureBot.id);
          const projectHost=await engine.getHost(fixtureBot.id),tools=projectHost.session.agent.state.tools;
          const info=tools.find(t=>t.name==="workspace_info");
          const result=info&&await info.execute("smoke-workspace",{},new AbortController().signal,()=>{});
          const checks={cwd:projectHost.session.sessionManager.getCwd()===realpathSync(project),history:!!priorSessionFile&&existsSync(priorSessionFile)&&projectHost.session.sessionFile===priorSessionFile&&projectHost.session.messages.some(m=>m.role==="user"&&m.content==="Workspace routing smoke fixture"),prompt:projectHost.session.systemPrompt.includes(`Selected coding workspace: ${project}`),delete:tools.some(t=>t.name==="delete_file"),restricted:!tools.some(t=>["bash","edit","write"].includes(t.name)),info:result?.content.some(c=>c.type==="text"&&c.text===`Selected coding workspace: ${project}`)===true};
          workspaceRouted=Object.values(checks).every(Boolean);if(!workspaceRouted)console.log("PIKINS_WORKSPACE_CHECK",JSON.stringify(checks));
        }finally{await engine.prepareBotDeletion(fixtureBot.id);engine.forgetBot(fixtureBot.id);await store.transaction(() => {store.data.bots=store.data.bots.filter(b=>b.id!==fixtureBot.id);});}
        let ui:{koofrSettings?:boolean;koofrConfirmation?:boolean;koofrWorker?:boolean;restoreLifecycle?:boolean;dragDrop?:boolean;themedDialogs?:boolean;modelOverrides?:boolean;catalogueRefresh?:boolean;sidebarOrganization?:boolean;searchableModels?:boolean;avatarAccessories?:boolean;docfooAvatar?:boolean;pixelAvatars?:boolean;avatarPersona?:boolean;avatarActivity?:boolean;replyDots?:boolean;avatarPersistence?:boolean;docfoo?:boolean;appearanceThemes?:boolean;fontSlider?:boolean;providerLogos?:boolean;stateAnimations?:boolean;peerCommunication?:boolean;mentions?:boolean;collaborationHistory?:boolean;collaborationStop?:boolean;chiefHub?:boolean;undo:boolean;compaction:boolean;clearRemoved:boolean;sessionControls:boolean;completedReplies:boolean;replyArrival:boolean;qna:boolean;markdown:boolean;sanitized:boolean;quietTools:boolean;cleanChat:boolean;failedTurnHidden:boolean;teammateStyle:boolean;settingsTabs:boolean;appendPromptSetting:boolean;theater:boolean;previewLive:boolean;previewRestored:boolean;modalShielded:boolean;avatar:boolean;avatarVariety:boolean;hiddenScrollbar:boolean;creationAnimated:boolean;unsafeLinkBlocked:boolean;stableMessages:boolean;stablePreview:boolean;realStatus:boolean;botSwitch:boolean;routinesVisible:boolean;desktopPreview:boolean;fullZoom:boolean;frameOpens:boolean;sideIconActive:boolean;emptyPlaceholder:boolean;statusWaitElapsed:boolean;singleSpaceButton:boolean;formsPolished:boolean;composerPolished:boolean;themeSurfaces:boolean;activityQuiet:boolean;workspaceStrip:boolean;responseOptions:boolean;gentleContrast:boolean;sendStopSwap:boolean;sessionStats:boolean;routineMarker:boolean;creationSelection:boolean;workspaceOpen:boolean;approvalControls:boolean;quietApprovals:boolean}|undefined;
        if(uiSmoke){
          engine.onChange=()=>{};
          const shot=async(name:string)=>{try{await new Promise(resolve=>setTimeout(resolve,100));const file=path.join(app.getPath('userData'),`${name}.png`);let image=await win.capturePage();if(image.isEmpty())image=await win.webContents.capturePage();if(!image.isEmpty()){writeFileSync(file,image.toPNG());console.log('PIKINS_FORM_SHOT',file);}}catch{}};
          const originalSnapshot=engine.snapshot.bind(engine),catalog=originalSnapshot().models;
          const creationModel=catalog[0]??{key:'ui/creation-model',name:'Creation fixture',provider:'UI fixture',levels:['off','low','high']};
          const creationThinking=creationModel.levels?.[0]??'off';
          const emptyCatalog=originalSnapshot();emptyCatalog.models=[];smokePreviewOverride=emptyCatalog;emit('app:view',emptyCatalog);await new Promise(resolve=>setTimeout(resolve,150));
          await win.webContents.executeJavaScript("document.getElementById('modal').classList.add('hidden');document.getElementById('create').click()");
          let creationSelection=await win.webContents.executeJavaScript("document.getElementById('create-model').value===''&&document.getElementById('create-model').disabled&&document.getElementById('create-thinking').value===''&&document.querySelector('#modal .dialog-actions .primary').disabled&&document.querySelector('#create-model-connection .form-hint').textContent.includes('provider')&&!document.getElementById('create-model-connection').open&&document.querySelector('.connection-summary').textContent==='No model connected'") as boolean;
          await win.webContents.executeJavaScript("document.getElementById('create-model-connection').open=true;document.querySelector('#create-model-connection .text-button').click()");
          const providerShortcut=await win.webContents.executeJavaScript("document.getElementById('providers-tab')?.getAttribute('aria-selected')==='true'&&!document.getElementById('providers-tab-panel')?.classList.contains('hidden')&&document.getElementById('settings-tab-panel')?.classList.contains('hidden')") as boolean;
          await win.webContents.executeJavaScript("document.querySelector('#modal .dialog-header button').click()");
          engine.snapshot=()=>({...originalSnapshot(),models:catalog.length?catalog:[creationModel]});
          smokePreviewOverride=engine.snapshot();emit('app:view',smokePreviewOverride);await new Promise(resolve=>setTimeout(resolve,150));
          creationSelection&&=await action('bot:create',{name:'Missing selection fixture'}).then(()=>false,()=>true);
          await win.webContents.executeJavaScript("document.getElementById('create').click()");
          creationSelection&&=await win.webContents.executeJavaScript("document.getElementById('create-model').value===''&&document.getElementById('create-thinking').value===''&&document.getElementById('create-model').required&&document.getElementById('create-thinking').required&&document.querySelector('#modal .dialog-actions .primary').disabled") as boolean;
          let formsPolished=await win.webContents.executeJavaScript("(()=>{const color=document.querySelector('#modal .custom-color'),footer=document.querySelector('#modal .dialog-actions');return document.querySelectorAll('#modal .color-swatch').length===9&&color.getBoundingClientRect().width<35&&getComputedStyle(footer).display==='flex'&&footer.parentElement===document.querySelector('#modal .dialog-body').parentElement})()") as boolean;
          await win.webContents.executeJavaScript("document.querySelector('#modal .bot-identity input').value='Marble';document.querySelector('#modal .bot-identity input').dispatchEvent(new Event('input'));document.querySelector('#modal .color-swatch[data-color=\"#eb81a9\"]').click()");
          formsPolished&&=await win.webContents.executeJavaScript("document.querySelector('#modal .bot-avatar-preview .avatar').dataset.color==='#eb81a9'&&document.querySelector('#modal .color-swatch.selected').getAttribute('aria-pressed')==='true'") as boolean;
          formsPolished&&=await win.webContents.executeJavaScript("document.querySelector('.avatar-controls').nextElementSibling.classList.contains('accessories-field')&&['hat','glasses','outfit'].every(slot=>document.getElementById('avatar-'+slot).value==='none')") as boolean;
          await win.webContents.executeJavaScript("(()=>{for(const [slot,value] of Object.entries({hat:'cap',glasses:'round',outfit:'lab-coat'})){const input=document.getElementById('avatar-'+slot);input.value=value;input.dispatchEvent(new Event('change'))}})()");
          formsPolished&&=await win.webContents.executeJavaScript("(()=>{const before=document.querySelector('#modal .bot-avatar-preview .avatar').dataset.species,persona=document.getElementById('avatar-persona');persona.value=before==='dog'?'cat':'dog';persona.dispatchEvent(new Event('change'));const after=document.querySelector('#modal .bot-avatar-preview .avatar');return after.dataset.species===persona.value&&after.dataset.species!==before&&persona.options.length===12&&!document.querySelector('.avatar-refresh')&&after.dataset.color==='#eb81a9'&&after.dataset.accessories==='cap:round:lab-coat'&&after.querySelectorAll('.mascot-eye').length===2})()") as boolean;
          const creationAvatar=await win.webContents.executeJavaScript("(()=>{const a=document.querySelector('#modal .bot-avatar-preview .avatar');return {variant:Number(a.dataset.shape),art:a.querySelector('svg').outerHTML,accessories:Object.fromEntries(['hat','glasses','outfit'].map(slot=>[slot,document.getElementById('avatar-'+slot).value]))}})()") as {variant:number;art:string;accessories:AvatarAccessories};
          creationSelection&&=await win.webContents.executeJavaScript("document.querySelector('#modal .dialog-actions .primary').disabled") as boolean;
          await win.webContents.executeJavaScript(`document.getElementById('create-model-connection').open=true;const model=document.getElementById('create-model');model.value=${JSON.stringify(creationModel.key)};model.dispatchEvent(new Event('change'))`);
          creationSelection&&=await win.webContents.executeJavaScript("document.getElementById('create-thinking').value===''&&document.querySelector('#modal .dialog-actions .primary').disabled") as boolean;
          await win.webContents.executeJavaScript(`const thinking=document.getElementById('create-thinking');thinking.value=${JSON.stringify(creationThinking)};thinking.dispatchEvent(new Event('change'))`);
          creationSelection&&=await win.webContents.executeJavaScript("(()=>{const fields=[...document.querySelectorAll('#modal .bot-selection .field')];return !document.querySelector('#modal .dialog-actions .primary').disabled&&fields.length===2&&Math.abs(fields[0].getBoundingClientRect().y-fields[1].getBoundingClientRect().y)<1})()") as boolean;
          await shot('create-bot');
          smokePreviewOverride=null;
          await win.webContents.executeJavaScript("document.querySelector('#modal .dialog-actions .primary').click()");
          let creationAnimated=false;
          for(let i=0;i<35;i++){
            creationAnimated=await win.webContents.executeJavaScript("!document.getElementById('birth-overlay').classList.contains('hidden')&&getComputedStyle(document.querySelector('#birth-overlay .born')).animationName.includes('born')") as boolean;
            if(creationAnimated)break;await new Promise(resolve=>setTimeout(resolve,100));
          }
          await win.webContents.executeJavaScript("document.querySelector('#birth-overlay .primary')?.click()");
          const created=store.data.bots.find(bot=>bot.name==='Marble');
          formsPolished&&=created?.avatarVariant===creationAvatar.variant&&JSON.stringify(created.accessories)===JSON.stringify(creationAvatar.accessories)&&await win.webContents.executeJavaScript(`document.querySelector('#bot-icon svg').outerHTML===${JSON.stringify(creationAvatar.art)}`) as boolean;
          creationSelection&&=created?.modelKey===creationModel.key&&created.defaultModelKey===creationModel.key&&created.thinking===creationThinking&&created.defaultThinking===creationThinking&&store.data.lastBotSelection?.modelKey===creationModel.key&&store.data.lastBotSelection.thinking===creationThinking;
          await action("activate",{botId:chief.id});emit('app:view',engine.snapshot());await new Promise(resolve=>setTimeout(resolve,150));
          await win.webContents.executeJavaScript("document.getElementById('create').click()");
          creationSelection&&=await win.webContents.executeJavaScript(`document.getElementById('create-model').value===${JSON.stringify(creationModel.key)}&&document.getElementById('create-thinking').value===${JSON.stringify(creationThinking)}&&!document.getElementById('create-model-connection').open&&document.querySelector('.connection-summary').textContent.includes(${JSON.stringify(creationModel.name)})&&document.querySelector('#modal .dialog-actions .primary').disabled`) as boolean;
          await win.webContents.executeJavaScript("document.querySelector('#modal .dialog-header button').click()");
          engine.snapshot=originalSnapshot;
          await scheduler.add({botId:chief.id,name:"News watch",prompt:"Check public news",schedule:{kind:"interval",minutes:15}});
          await scheduler.add({botId:chief.id,name:"Morning review",prompt:"Summarize priorities",schedule:{kind:"daily",time:"07:00",timezone:"UTC"}});
          const preview=engine.snapshot(),selected=preview.views.find(v=>v.bot.id===chief.id)!;
          const at=Date.now();selected.messages=[
            {role:"routine",text:"News watch",time:at-180_000},
            {role:"assistant",text:"No news worth flagging yet.",time:at-170_000},
            {role:"user",text:"Can you check on the team?",time:at-120_000},
            {role:"tool",toolName:"bot_status",text:"internal team status",time:at-116_000},
            {role:"assistant",text:"Everyone is ready.",time:at-110_000},
            {role:"user",text:"Could you look something up and give me a short **summary**?",time:at-90_000},
            {role:"tool",toolName:"composio_find_tools",text:'{\"tools\":[{\"grantId\":\"demo-id\",\"inputSchema\":{\"type\":\"object\"}}]}',time:at-50_000},
            {role:"tool",toolName:"navigate",text:"Opened a safe browser page.",time:at-45_000},
            {role:"tool",toolName:"read_page",text:"Large page content stays out of chat.",time:at-42_000},
            {role:"assistant",text:"## Here’s the short version\n\nI found **three useful things**:\n\n- A clear overview\n- An example with `code`\n- A [source](https://example.com)\n\n| Item | Result |\n| --- | --- |\n| A | Ready |\n\n```js\nconsole.log('safe');\n```\n\n[unsafe](javascript:alert(1)) <script>window.uiLeak=true</script><img src=x onerror=\"window.uiLeak=true\">",time:at},
          ];
          smokePreviewOverride=preview;emit("app:view",preview);
          for(let i=0;i<20;i++){
            ui=await win.webContents.executeJavaScript("({markdown:!!document.querySelector('.markdown h2')&&!!document.querySelector('.markdown strong')&&!!document.querySelector('.markdown pre code')&&!!document.querySelector('.markdown table'),sanitized:!document.querySelector('.markdown script,.markdown img,.markdown a[href^=javascript]')&&!window.uiLeak,quietTools:document.querySelectorAll('.message.tool,.computer-card').length===0&&document.querySelectorAll('.browser-activity-card').length===1&&document.querySelector('.browser-activity-summary')?.textContent.includes('2 browser actions'),cleanChat:!document.querySelector('.error-message,.error-technical')&&!document.getElementById('transcript').textContent.includes('Something went wrong'),avatar:!!document.querySelector('.avatar svg'),avatarVariety:new Set([document.querySelectorAll('.bot-row .avatar')[0]?.dataset.shape,document.querySelectorAll('.bot-row .avatar')[2]?.dataset.shape]).size===2,hiddenScrollbar:getComputedStyle(document.getElementById('transcript')).scrollbarWidth==='none',theater:false})") as typeof ui;
            if(ui?.markdown&&ui.quietTools)break;await new Promise(resolve=>setTimeout(resolve,150));
          }
          ui!.formsPolished=formsPolished&&store.data.bots.find(b=>b.name==='Marble')?.color==='#eb81a9';
          ui!.creationSelection=creationSelection;
          ui!.teammateStyle=[chiefHost,workerHost].every(host=>host.session.systemPrompt.includes(DEFAULT_BOT_APPEND_PROMPT)&&host.session.systemPrompt.includes('Never bypass tool gates.'));
          ui!.settingsTabs=providerShortcut;
          ui!.routineMarker=await win.webContents.executeJavaScript("(()=>{const marker=document.querySelector('.routine-event');return marker?.textContent.includes('Routine · News watch')&&!marker.closest('.message.user')&&!marker.querySelector('.bubble')&&document.querySelectorAll('.message.user').length===2&&!document.getElementById('transcript').textContent.includes('[Scheduled routine:')})()") as boolean;
          ui!.themeSurfaces=await win.webContents.executeJavaScript("['.center','.sidebar','.detail'].every(selector=>{const s=getComputedStyle(document.querySelector(selector));return s.backgroundImage==='none'&&s.backgroundColor==='rgb(0, 0, 0)'})") as boolean;
          ui!.activityQuiet=await win.webContents.executeJavaScript("!document.getElementById('activity-count')&&document.getElementById('activity-toggle').textContent.trim()==='Team activity'") as boolean;
          ui!.workspaceStrip=await win.webContents.executeJavaScript("document.getElementById('workspace-label').textContent==='none'&&document.querySelector('.workspace-strip').getBoundingClientRect().height<=26") as boolean;
          await win.webContents.executeJavaScript("document.getElementById('toast').classList.add('hidden');document.getElementById('open-workspace').click()");
          ui!.workspaceOpen=await action('bot:workspace-open',{botId:chief.id})===false&&await win.webContents.executeJavaScript("(()=>{const edit=document.getElementById('edit-bot'),open=document.getElementById('open-workspace'),notice=document.getElementById('workspace-notice');return !document.getElementById('compact-chat')&&edit.nextElementSibling.id==='clear-chat'&&edit.nextElementSibling.nextElementSibling.id==='docfoo-browse'&&edit.nextElementSibling.nextElementSibling.classList.contains('hidden')&&edit.nextElementSibling.nextElementSibling.nextElementSibling===open&&open.nextElementSibling.id==='more-options'&&[edit,open].every(button=>button.querySelector('svg')&&button.textContent.trim()===''&&button.getAttribute('aria-label')&&button.getBoundingClientRect().width===34)&&!notice.classList.contains('hidden')&&notice.getAttribute('role')==='status'&&notice.textContent.includes('No workspace selected')&&notice.getBoundingClientRect().height<=22&&document.getElementById('toast').classList.contains('hidden')})()") as boolean;
          const oldWorkspace=selected.bot.workspace,oldModelKey=selected.bot.modelKey,oldViewModel=selected.modelKey,oldModels=preview.models,oldUsage=selected.usage;
          const workspaceFixture=path.join(app.getPath('userData'),'Example project'),modelFixture={key:'ui/long-name',name:'A deliberately long model name that remains fully readable in the header settings',provider:'UI fixture provider'};
          selected.bot.workspace=workspaceFixture;selected.bot.modelKey=modelFixture.key;selected.modelKey=modelFixture.key;selected.usage={input:1234,output:56,cost:.012,contextPercent:null,contextTokens:345,contextEstimated:false};preview.models=[...oldModels,modelFixture];emit('app:view',preview);await new Promise(resolve=>setTimeout(resolve,150));
          ui!.workspaceStrip&&=await win.webContents.executeJavaScript(`document.getElementById('workspace-label').textContent===${JSON.stringify(workspaceFixture)}&&document.getElementById('workspace-label').title===${JSON.stringify(workspaceFixture)}`) as boolean;
          await win.webContents.executeJavaScript("document.getElementById('more-options').click()");
          ui!.responseOptions=await win.webContents.executeJavaScript(`(()=>{const label=document.getElementById('model-value');return !document.getElementById('compact-chat')&&document.getElementById('edit-bot').nextElementSibling.id==='clear-chat'&&document.getElementById('clear-chat').nextElementSibling.id==='docfoo-browse'&&document.getElementById('docfoo-browse').classList.contains('hidden')&&document.getElementById('docfoo-browse').nextElementSibling.id==='open-workspace'&&document.getElementById('open-workspace').nextElementSibling.id==='more-options'&&!document.querySelector('.composer #more-options,.compose-wrap #model')&&!document.getElementById('model-name')&&document.getElementById('more-options').getAttribute('aria-expanded')==='true'&&label.textContent===${JSON.stringify(`${modelFixture.name} · ${modelFixture.provider}`)}&&label.scrollWidth<=label.clientWidth})()`) as boolean;
          await win.webContents.executeJavaScript("document.querySelector('#model-picker summary').click()");
          ui!.responseOptions&&=await win.webContents.executeJavaScript(`document.getElementById('model-picker').open&&document.querySelector('.model-choice.selected').textContent===${JSON.stringify(`${modelFixture.name} · ${modelFixture.provider}`)}&&document.querySelector('.model-choice.selected').getAttribute('aria-pressed')==='true'`) as boolean;
          ui!.sessionStats=await win.webContents.executeJavaScript("document.getElementById('session-stats-title').textContent==='Chat stats'&&!document.getElementById('usage')&&!document.getElementById('session-tokens')&&[...document.querySelectorAll('#session-stats dt')].map(node=>node.textContent).join(',')==='Context,Price'&&document.getElementById('context-tokens').textContent==='345 tokens'&&document.getElementById('context-tokens').dataset.estimated==='false'&&document.getElementById('session-cost').textContent==='$0.012'") as boolean;
          ui!.themeSurfaces&&=await win.webContents.executeJavaScript("(()=>{const s=getComputedStyle(document.getElementById('response-options'));return s.backgroundImage==='none'&&s.backgroundColor==='rgb(0, 0, 0)'&&s.borderTopColor==='rgb(66, 66, 66)'})()") as boolean;
          await win.webContents.executeJavaScript("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))");
          ui!.responseOptions&&=await win.webContents.executeJavaScript("document.getElementById('response-options').classList.contains('hidden')&&document.getElementById('more-options').getAttribute('aria-expanded')==='false'") as boolean;
          selected.bot.workspace=oldWorkspace;selected.bot.modelKey=oldModelKey;selected.modelKey=oldViewModel;selected.usage=oldUsage;preview.models=oldModels;emit('app:view',preview);await new Promise(resolve=>setTimeout(resolve,150));
          ui!.composerPolished=await win.webContents.executeJavaScript("(()=>{const buttons=['attach','send'].map(id=>document.getElementById(id)),rects=buttons.map(b=>b.getBoundingClientRect());window.__idleSend={x:rects[1].x,y:rects[1].y,width:rects[1].width};return buttons.every(b=>!!b.querySelector('svg'))&&Math.abs(rects[0].y+rects[0].height/2-rects[1].y-rects[1].height/2)<1&&document.getElementById('send').textContent.trim()===''})()") as boolean;
          ui!.composerPolished&&=await win.webContents.executeJavaScript("(()=>{const box=document.querySelector('.composer'),input=document.getElementById('message');input.focus();const s=getComputedStyle(box),f=getComputedStyle(input),ok=parseFloat(s.borderTopWidth)>0&&parseFloat(s.borderTopWidth)<=1&&s.borderRadius==='28px'&&s.backgroundColor==='rgb(34, 34, 34)'&&f.outlineStyle==='none';input.blur();return ok&&getComputedStyle(box).backgroundImage==='none'})()") as boolean;
          ui!.gentleContrast=await win.webContents.executeJavaScript("(()=>{const rgb=c=>c.match(/\\d+/g).slice(0,3).map(Number),lum=c=>{const v=rgb(c).map(n=>n/255).map(n=>n<=.04045?n/12.92:((n+.055)/1.055)**2.4);return v[0]*.2126+v[1]*.7152+v[2]*.0722};return ['.message.user .bubble','.message.assistant .bubble','#send'].every(selector=>{const s=getComputedStyle(document.querySelector(selector));const foreground=lum(s.color),background=lum(s.backgroundColor);return (Math.max(foreground,background)+.05)/(Math.min(foreground,background)+.05)>=4.5})})()") as boolean;
          ui!.gentleContrast&&=await win.webContents.executeJavaScript("(()=>{const bubble=getComputedStyle(document.querySelector('.message.user .bubble')),send=getComputedStyle(document.getElementById('send'));return bubble.backgroundColor==='rgb(74, 74, 74)'&&send.backgroundColor==='rgb(196, 196, 196)'&&bubble.color==='rgb(201, 201, 201)'&&send.color==='rgb(21, 21, 21)'})()") as boolean;
          await win.webContents.executeJavaScript("window.__stableReply=document.querySelector('.message.assistant');window.__stableRow=document.querySelector('.bot-row');window.__stableAvatar=document.querySelector('.bot-row .avatar');window.__stableBrowser=document.querySelector('.browser-activity-card')");
          const written=selected.messages.find(m=>m.role==="assistant"&&m.text.startsWith("##"))!;written.text+="\n\nOne more useful detail.";
          selected.busy=true;selected.activity="Reading the page on example.com…";emit("app:view",preview);await new Promise(resolve=>setTimeout(resolve,250));
          ui!.stableMessages=await win.webContents.executeJavaScript("window.__stableReply===document.querySelector('.message.assistant')&&window.__stableRow===document.querySelector('.bot-row')&&window.__stableAvatar===document.querySelector('.bot-row .avatar')&&window.__stableBrowser===document.querySelector('.browser-activity-card')") as boolean;
          ui!.sendStopSwap=await win.webContents.executeJavaScript("(()=>{const r=document.getElementById('stop').getBoundingClientRect();return document.getElementById('send').classList.contains('hidden')&&!document.getElementById('stop').classList.contains('hidden')&&Math.abs(r.x-window.__idleSend.x)<1&&Math.abs(r.y-window.__idleSend.y)<1&&r.width===window.__idleSend.width})()") as boolean;
          ui!.realStatus=await win.webContents.executeJavaScript("document.querySelector('.working-state')?.title==='Reading the page on example.com'&&document.querySelector('.working').dataset.phase==='working'&&!document.querySelector('.working-label').hidden&&document.querySelector('.working-label').textContent==='Reading the page on example.com'&&document.querySelector('.bot-row.selected .bot-preview').textContent==='Reading the page on example.com'") as boolean;
          selected.activity="I am thinking…";selected.activitySince=Date.now();emit("app:view",preview);await new Promise(resolve=>setTimeout(resolve,250));
          ui!.realStatus&&=await win.webContents.executeJavaScript("document.querySelector('.working-state')?.title==='Thinking'&&document.querySelector('.working').dataset.phase==='working'&&!document.querySelector('.working-label').hidden&&document.querySelector('.working-label').textContent==='Thinking'&&document.querySelector('.bot-row.selected .bot-preview').textContent==='Thinking'") as boolean;
          selected.activity="I am waiting for a response…";selected.activitySince=Date.now()-65_000;emit("app:view",preview);await new Promise(resolve=>setTimeout(resolve,250));
          ui!.statusWaitElapsed=await win.webContents.executeJavaScript("document.querySelector('.working-state')?.title.startsWith('Responding · 1m')&&document.querySelector('.bot-row.selected')?.title.includes('Responding · 1m')&&document.querySelector('.working-label').textContent==='Responding'&&document.querySelector('.bot-row.selected .bot-preview').textContent==='Responding'") as boolean;
          ui!.singleSpaceButton=await win.webContents.executeJavaScript("!document.getElementById('browser-expand')&&document.querySelectorAll('.chat-head #toggle-panel').length===1&&document.getElementById('toggle-panel').title===\"View your bot's space (S)\"") as boolean;
          selected.busy=false;emit("app:view",preview);await new Promise(resolve=>setTimeout(resolve,150));
          ui!.sendStopSwap&&=await win.webContents.executeJavaScript("!document.getElementById('send').classList.contains('hidden')&&document.getElementById('stop').classList.contains('hidden')") as boolean;
          await win.webContents.executeJavaScript("document.getElementById('toggle-panel').click()");
          for(let i=0;i<30;i++){
            const rect=await win.webContents.executeJavaScript("(()=>{const r=document.getElementById('screen-surface').getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}})()") as {x:number;y:number;width:number;height:number};
            const bounds=(chiefBrowser as unknown as {bounds:{x:number;y:number;width:number;height:number}}).bounds;
            ui!.previewLive=chiefBrowser.visible&&bounds.width>240&&bounds.height>100&&Math.abs(bounds.x-rect.x)<3&&Math.abs(bounds.y-rect.y)<3;
            ui!.routinesVisible=await win.webContents.executeJavaScript("document.querySelectorAll('.routine-row').length===2&&!document.querySelector('.detail-tabs')") as boolean;
            if(ui!.previewLive)break;
            await new Promise(resolve=>setTimeout(resolve,100));
          }
          const wc=chiefBrowser.getWebContents()!;
          ui!.desktopPreview=Math.abs(wc.getZoomFactor()-1)<.01&&(await wc.executeJavaScript('innerWidth') as number)>=1000&&Math.abs((await wc.executeJavaScript('devicePixelRatio') as number)-(await win.webContents.executeJavaScript('devicePixelRatio') as number))<.01;
          ui!.sideIconActive=await win.webContents.executeJavaScript("document.getElementById('toggle-panel').classList.contains('active')&&document.getElementById('toggle-panel').getAttribute('aria-pressed')==='true'") as boolean;
          const beforeBounds=JSON.stringify((chiefBrowser as unknown as {bounds:unknown}).bounds);
          await win.webContents.executeJavaScript("window.__stableScreen=document.getElementById('screen-surface');document.getElementById('transcript').scrollTop=32");
          written.text+="\n\nAn additional paragraph while the browser stays still.";emit("app:view",preview);await new Promise(resolve=>setTimeout(resolve,260));
          ui!.stablePreview=beforeBounds===JSON.stringify((chiefBrowser as unknown as {bounds:unknown}).bounds)&&await win.webContents.executeJavaScript("window.__stableScreen===document.getElementById('screen-surface')&&!document.querySelector('.detail-tabs')") as boolean;
          await win.webContents.executeJavaScript("document.getElementById('edit-bot').click()");
          for(let i=0;i<20&&chiefBrowser.visible;i++)await new Promise(resolve=>setTimeout(resolve,100));
          const hiddenWhenModal=!chiefBrowser.visible;
          ui!.formsPolished&&=await win.webContents.executeJavaScript("(()=>{const buttons=[...document.querySelectorAll('#modal .workspace-actions button')];return !document.querySelector('#modal .bot-defaults,#modal .bot-selection')&&!document.getElementById('modal').textContent.includes('Default model')&&!document.getElementById('modal').textContent.includes('Default thinking')&&document.querySelector('#modal .workspace-info strong')?.textContent==='Workspace'&&document.querySelector('#modal .workspace-description')?.textContent.includes('Relative file paths use this workspace; file access elsewhere asks permission.')&&buttons.length===2&&Math.abs(buttons[0].getBoundingClientRect().y+buttons[0].offsetHeight/2-buttons[1].getBoundingClientRect().y-buttons[1].offsetHeight/2)<1&&!!document.querySelector('#modal .dialog-actions .primary')})()") as boolean;
          ui!.themeSurfaces&&=await win.webContents.executeJavaScript("(()=>{const dialog=getComputedStyle(document.querySelector('#modal .dialog')),avatar=getComputedStyle(document.querySelector('#modal .bot-avatar-preview')),workspace=getComputedStyle(document.querySelector('#modal .workspace-card'));return dialog.backgroundImage==='none'&&dialog.backgroundColor==='rgb(0, 0, 0)'&&avatar.backgroundColor==='rgb(32, 32, 32)'&&workspace.backgroundColor==='rgb(32, 32, 32)'})()") as boolean;
          ui!.gentleContrast&&=await win.webContents.executeJavaScript("(()=>{const save=getComputedStyle(document.querySelector('#modal .dialog-actions .primary')).backgroundColor;return save===getComputedStyle(document.getElementById('send')).backgroundColor&&save!==getComputedStyle(document.querySelector('.message.user .bubble')).backgroundColor})()") as boolean;
          await shot('customize-chief');
          await win.webContents.executeJavaScript("document.querySelector('#modal .memory-input').value='UI fixture preference';document.querySelector('#modal .color-swatch[data-color=\"#59c3b0\"]').click();document.querySelector('#modal .dialog-actions .primary').click()");
          for(let i=0;i<25&&!chiefBrowser.visible;i++)await new Promise(resolve=>setTimeout(resolve,100));
          ui!.formsPolished&&=store.bot(chief.id).memory.includes('UI fixture preference')&&store.bot(chief.id).color==='#59c3b0';
          ui!.modalShielded=hiddenWhenModal&&chiefBrowser.visible;
          await win.webContents.executeJavaScript("document.querySelector('.routine-edit').click()");
          ui!.formsPolished&&=await win.webContents.executeJavaScript("(()=>{const save=document.querySelector('#modal .dialog-actions .primary').getBoundingClientRect(),remove=document.querySelector('#modal .dialog-actions .danger').getBoundingClientRect();return Math.abs(save.y+save.height/2-remove.y-remove.height/2)<1&&getComputedStyle(document.querySelector('.schedule-fields')).display==='grid'})()") as boolean;
          await shot('edit-routine');
          await win.webContents.executeJavaScript("const repeat=document.querySelector('#modal .schedule-fields select');repeat.value='daily';repeat.dispatchEvent(new Event('change'))");
          ui!.formsPolished&&=await win.webContents.executeJavaScript("!document.querySelector('#modal input[type=time]').parentElement.classList.contains('hidden')&&document.querySelector('#modal input[type=number]').parentElement.classList.contains('hidden')") as boolean;
          await win.webContents.executeJavaScript("document.querySelector('#modal .dialog-header button').click()");
          for(let i=0;i<20&&!chiefBrowser.visible;i++)await new Promise(resolve=>setTimeout(resolve,100));
          wc.sendInputEvent({type:'mouseDown',x:45,y:45,button:'left',clickCount:1});wc.sendInputEvent({type:'mouseUp',x:45,y:45,button:'left',clickCount:1});
          for(let i=0;i<25;i++){if(await win.webContents.executeJavaScript("document.getElementById('sidepanel').classList.contains('browser-theater')") as boolean)break;await new Promise(resolve=>setTimeout(resolve,100));}
          ui!.frameOpens=await win.webContents.executeJavaScript("document.getElementById('sidepanel').classList.contains('browser-theater')") as boolean;
          ui!.creationAnimated=creationAnimated;
          ui!.unsafeLinkBlocked=await action("link:open",{url:"javascript:alert(1)"}).then(()=>false,()=>true);
          ui!.theater=await win.webContents.executeJavaScript("document.getElementById('sidepanel').classList.contains('browser-theater')&&!document.getElementById('browser-dim').classList.contains('hidden')") as boolean;
          ui!.fullZoom=Math.abs(wc.getZoomFactor()-1)<.01;
          await win.webContents.executeJavaScript("document.getElementById('browser-dim').click()");
          await new Promise(resolve=>setTimeout(resolve,330));ui!.previewRestored=chiefBrowser.visible;
          await action("activate",{botId:worker.id});smokePreviewOverride=engine.snapshot();emit("app:view",smokePreviewOverride);
          for(let i=0;i<30&&!workerBrowser.visible;i++)await new Promise(resolve=>setTimeout(resolve,100));
          ui!.botSwitch=workerBrowser.visible&&!chiefBrowser.visible&&await win.webContents.executeJavaScript("document.getElementById('detail-name').textContent.includes('Worker')") as boolean;
          ui!.workspaceStrip&&=await win.webContents.executeJavaScript("document.getElementById('workspace-label').textContent==='none'") as boolean;
          const marble=store.data.bots.find(b=>b.name==='Marble')!;
          await action("activate",{botId:marble.id});smokePreviewOverride=engine.snapshot();emit("app:view",smokePreviewOverride);
          await new Promise(resolve=>setTimeout(resolve,200));
          ui!.emptyPlaceholder=await win.webContents.executeJavaScript("!!document.querySelector('#side-screen-art .empty-browser-scene')&&!document.getElementById('side-screen').classList.contains('screen-live')&&document.getElementById('screen-chrome-url').textContent==='A new tab'") as boolean;
          try{const file=path.join(app.getPath('userData'),'empty-browser.png');writeFileSync(file,(await win.capturePage()).toPNG());console.log('PIKINS_EMPTY_SHOT',file);}catch{}
          await win.webContents.executeJavaScript("document.getElementById('side-screen-frame').click()");
          ui!.emptyPlaceholder&&=await win.webContents.executeJavaScript("document.getElementById('sidepanel').classList.contains('browser-theater')&&!!document.getElementById('address')") as boolean;
          await win.webContents.executeJavaScript("document.getElementById('browser-dim').click()");
          await action("activate",{botId:chief.id});smokePreviewOverride=preview;emit("app:view",preview);
          await new Promise(resolve=>setTimeout(resolve,400));
          const [width,height]=win.getSize();win.setSize(900,590);
          await win.webContents.executeJavaScript("document.getElementById('edit-bot').click()");
          ui!.formsPolished&&=await win.webContents.executeJavaScript("(()=>{const dialog=document.querySelector('#modal .dialog').getBoundingClientRect(),save=document.querySelector('#modal .dialog-actions .primary').getBoundingClientRect();return save.bottom<=dialog.bottom&&save.bottom<=innerHeight&&document.querySelector('#modal .dialog-body').scrollHeight>0&&document.querySelector('#modal .dialog-body').scrollWidth<=document.querySelector('#modal .dialog-body').clientWidth})()") as boolean;
          await win.webContents.executeJavaScript("document.querySelector('#modal .dialog-header button').click()");
          const previousAlert=engine.onAlert;let permissionAlerts=0;engine.onAlert=()=>permissionAlerts++;
          try{
            await win.webContents.executeJavaScript("document.getElementById('toast').classList.add('hidden');document.getElementById('side-screen-frame').click();document.getElementById('more-options').click()");
            const allowed=engine.approvals.request(chief.id,'write_file','Write a project file in a long workspace path. '.repeat(30));await store.flush();
            emit('app:view',preview);await new Promise(resolve=>setTimeout(resolve,200));
            ui!.approvalControls=await win.webContents.executeJavaScript("(()=>{const card=document.querySelector('#approvals [data-approval-id]'),stack=document.getElementById('approvals');if(!card)return false;const buttons=[...card.querySelectorAll('button')],r=stack.getBoundingClientRect();return buttons.map(b=>b.textContent).join(',')==='Allow once,Allow action type,Allow all except high-risk,Deny'&&buttons.every(b=>{const box=b.getBoundingClientRect();return box.top>=r.top&&box.bottom<=r.bottom&&box.bottom<=innerHeight&&document.elementFromPoint(box.x+box.width/2,box.y+box.height/2)===b})&&card.querySelector('p').scrollHeight>card.querySelector('p').clientHeight&&document.getElementById('response-options').classList.contains('hidden')&&document.getElementById('browser-dim').classList.contains('hidden')&&document.getElementById('sidepanel').classList.contains('hidden')&&document.elementFromPoint(card.getBoundingClientRect().x+card.offsetWidth/2,card.querySelector('.approval-heading').getBoundingClientRect().y+5)===card.querySelector('.approval-heading')})()") as boolean;
            await shot('permission-actions');
            await win.webContents.executeJavaScript("document.querySelector('#approvals [data-approval-id] .primary').click()");
            ui!.approvalControls&&=await allowed;
            const denied=engine.approvals.request(chief.id,'delete_file','Delete the selected project file.');await store.flush();
            emit('app:view',preview);await new Promise(resolve=>setTimeout(resolve,150));
            await win.webContents.executeJavaScript("document.querySelector('#approvals [data-approval-id] .secondary').click()");
            ui!.approvalControls&&=!await denied;
            await new Promise(resolve=>setTimeout(resolve,150));
            ui!.quietApprovals=permissionAlerts===0&&await win.webContents.executeJavaScript("!document.querySelector('#approvals [data-approval-id]')&&document.getElementById('toast').classList.contains('hidden')") as boolean;
          }finally{engine.onAlert=previousAlert;engine.approvals.cancelBot(chief.id);}
          win.setSize(width,height);
          await new Promise(resolve=>setTimeout(resolve,250));
          await win.webContents.executeJavaScript("document.getElementById('plugins').click()");
          ui!.themeSurfaces&&=await win.webContents.executeJavaScript("(()=>{const dialog=getComputedStyle(document.querySelector('#modal .dialog')),intro=getComputedStyle(document.querySelector('#modal .plugin-intro')),tab=getComputedStyle(document.querySelector('#modal .plugin-tabs button.active'));const card=document.createElement('div');card.className='plugin-card';document.querySelector('#modal .plugin-grid').append(card);const cardColor=getComputedStyle(card).backgroundColor;card.remove();return document.getElementById('dialog-title').textContent==='Apps & Skills'&&document.getElementById('plugins').textContent.includes('Apps & Skills')&&document.querySelectorAll('#plugins svg rect').length===3&&document.querySelector('.catalogue-tabs button').textContent==='Apps'&&dialog.backgroundImage==='none'&&dialog.backgroundColor==='rgb(0, 0, 0)'&&intro.backgroundImage==='none'&&intro.backgroundColor==='rgb(32, 32, 32)'&&tab.backgroundColor==='rgb(41, 41, 41)'&&cardColor==='rgb(32, 32, 32)'})()") as boolean;
          await shot('plugins-dark');
          await win.webContents.executeJavaScript("document.querySelector('#modal .dialog-header button').click()");
          await win.webContents.executeJavaScript("document.getElementById('settings').click()");
          ui!.settingsTabs&&=await win.webContents.executeJavaScript("(()=>{const tabs=[...document.querySelectorAll('#modal .settings-tabs [role=tab]')],settings=document.getElementById('settings-tab-panel'),providers=document.getElementById('providers-tab-panel');return tabs.length===4&&tabs.map(t=>t.textContent).join(',')==='General,Providers,Composio,Shortcuts'&&tabs[2].getAttribute('aria-selected')==='false'&&document.getElementById('composio-tab-panel').classList.contains('hidden')&&tabs[0].getAttribute('aria-selected')==='true'&&tabs[0].getAttribute('aria-controls')===settings.id&&tabs[1].getAttribute('aria-selected')==='false'&&!settings.classList.contains('hidden')&&providers.classList.contains('hidden')&&settings.contains(document.getElementById('append-prompt'))&&!settings.querySelector('#system-prompt-bot,#system-prompt-text')&&settings.querySelector('h3')?.textContent==='Appearance'&&settings.lastElementChild.querySelector('h3')?.textContent==='Update & App data'&&document.getElementById('app-update-version')?.textContent?.startsWith('PiKins ')&&!!settings.querySelector('#appearance-theme')&&settings.querySelector('.append-prompt-actions .secondary')?.textContent==='Reset to default'&&settings.querySelector('.append-prompt-actions button.secondary')?.textContent==='Reset to default'&&getComputedStyle(document.querySelector('.settings-tabs')).flexDirection==='row'})()") as boolean;
          const previousAppend=store.data.futureBotAppendPrompt!,previousChiefPrompt=(await engine.getHost(chief.id)).session.systemPrompt;
          ui!.appendPromptSetting=previousAppend===DEFAULT_BOT_APPEND_PROMPT&&await win.webContents.executeJavaScript(`(()=>{const editor=document.getElementById('append-prompt');return editor.tagName==='TEXTAREA'&&editor.value===${JSON.stringify(previousAppend)}&&document.querySelector('.append-prompt-actions .primary').disabled})()`) as boolean;
          await win.webContents.executeJavaScript("document.getElementById('append-prompt').closest('.settings-disclosure').querySelector('summary').click();true");
          const [settingsWidth,settingsHeight]=win.getSize();win.setSize(900,590);await new Promise(resolve=>setTimeout(resolve,150));
          ui!.settingsTabs&&=await win.webContents.executeJavaScript("(()=>{const tabs=document.querySelector('.settings-tabs'),body=document.querySelector('.settings-dialog .dialog-body'),prompt=document.getElementById('append-prompt'),top=tabs.getBoundingClientRect().top;prompt.scrollIntoView({block:'center'});return tabs.getBoundingClientRect().top===top&&body.scrollWidth<=body.clientWidth&&prompt.clientWidth>250&&prompt.getBoundingClientRect().top<innerHeight&&document.querySelector('.settings-dialog').getBoundingClientRect().bottom<=innerHeight})()") as boolean;
          win.setSize(settingsWidth,settingsHeight);await new Promise(resolve=>setTimeout(resolve,150));
          await shot('settings-append-prompt');
          await win.webContents.executeJavaScript("document.getElementById('providers-tab').click()");
          ui!.settingsTabs&&=await win.webContents.executeJavaScript("document.getElementById('providers-tab').getAttribute('aria-selected')==='true'&&!document.getElementById('providers-tab-panel').classList.contains('hidden')&&document.getElementById('settings-tab-panel').classList.contains('hidden')&&document.getElementById('providers-tab-panel').querySelector('h3')?.textContent==='Model providers'&&!document.getElementById('providers-tab-panel').contains(document.getElementById('composio-api-key'))&&document.getElementById('composio-tab-panel').classList.contains('hidden')&&!document.getElementById('providers-tab-panel').textContent.includes('Open local data folder')") as boolean;
          ui!.settingsTabs&&=await win.webContents.executeJavaScript("(()=>{const settings=document.getElementById('settings-tab'),providers=document.getElementById('providers-tab'),composio=document.getElementById('composio-tab'),shortcuts=document.getElementById('shortcuts-tab'),key=(button,value)=>button.dispatchEvent(new KeyboardEvent('keydown',{key:value,bubbles:true,cancelable:true}));key(providers,'End');let ok=document.activeElement===shortcuts&&shortcuts.getAttribute('aria-selected')==='true'&&!document.getElementById('shortcuts-tab-panel').classList.contains('hidden')&&document.getElementById('shortcuts-tab-panel').contains(document.getElementById('speech-hotkey'));key(shortcuts,'ArrowRight');ok&&=document.activeElement===settings;key(settings,'ArrowLeft');ok&&=document.activeElement===shortcuts;key(shortcuts,'ArrowLeft');ok&&=document.activeElement===composio&&document.getElementById('composio-tab-panel').contains(document.getElementById('composio-api-key'));key(composio,'ArrowLeft');ok&&=document.activeElement===providers;key(providers,'Home');return ok&&document.activeElement===settings&&settings.getAttribute('aria-selected')==='true'})()") as boolean;
          await win.webContents.executeJavaScript("document.getElementById('composio-tab').click()");await shot('settings-composio');await win.webContents.executeJavaScript("document.getElementById('settings-tab').click()");
          const updatedAppend='Give short, precise updates.\nYour role and style: Calm and practical.';
          ui!.appendPromptSetting&&=await action('settings:append-prompt',{text:123}).then(()=>false,()=>true)&&await action('settings:append-prompt',{text:'x'.repeat(12001)}).then(()=>false,()=>true);
          await win.webContents.executeJavaScript(`(()=>{const editor=document.getElementById('append-prompt');editor.value=${JSON.stringify(updatedAppend)};editor.dispatchEvent(new Event('input'));document.querySelector('.append-prompt-actions button.primary').click()})()`);
          let savedNotice=false;
          for(let i=0;i<30;i++){
            savedNotice=await win.webContents.executeJavaScript("document.querySelector('.append-prompt-status').textContent.includes('only to bots created from now on')&&document.querySelector('.append-prompt-actions button.primary').disabled") as boolean;
            if(savedNotice)break;await new Promise(resolve=>setTimeout(resolve,100));
          }
          ui!.appendPromptSetting&&=store.data.futureBotAppendPrompt===updatedAppend&&savedNotice;
          ui!.appendPromptSetting&&=(await engine.getHost(chief.id)).session.systemPrompt===previousChiefPrompt&&!previousChiefPrompt.includes(updatedAppend)&&chief.appendPrompt===previousAppend&&worker.appendPrompt===previousAppend;
          engine.resetBot(chief.id);
          ui!.appendPromptSetting&&=(await engine.getHost(chief.id)).session.systemPrompt.includes(previousAppend)&&!(await engine.getHost(chief.id)).session.systemPrompt.includes(updatedAppend);
          const futureFixture=await store.addBot('Future prompt fixture','#123abc','',{modelKey:creationModel.key,thinking:creationThinking});
          try{const futureHost=await engine.getHost(futureFixture.id);ui!.appendPromptSetting&&=futureFixture.appendPrompt===updatedAppend&&futureHost.session.systemPrompt.includes(updatedAppend)&&futureHost.session.systemPrompt.includes('Never bypass tool gates')&&!futureHost.session.systemPrompt.includes(previousAppend);}
          finally{await engine.prepareBotDeletion(futureFixture.id);engine.forgetBot(futureFixture.id);await store.transaction(() => {store.data.bots=store.data.bots.filter(bot=>bot.id!==futureFixture.id);store.data.activeBotId=chief.id;});}
          await win.webContents.executeJavaScript("document.querySelector('.append-prompt-actions .secondary').click()");
          ui!.appendPromptSetting&&=await win.webContents.executeJavaScript(`(()=>{const editor=document.getElementById('append-prompt'),actions=document.querySelector('.append-prompt-actions');return editor.value===${JSON.stringify(previousAppend)}&&!actions.querySelector('.primary').disabled&&document.querySelector('.append-prompt-status').textContent.includes('Save to apply it to future bots')&&Math.abs(actions.children[0].getBoundingClientRect().y-actions.children[1].getBoundingClientRect().y)<1})()`) as boolean;
          ui!.appendPromptSetting&&=store.data.futureBotAppendPrompt===updatedAppend&&futureFixture.appendPrompt===updatedAppend;
          await win.webContents.executeJavaScript("document.querySelector('.append-prompt-actions .primary').click()");
          for(let i=0;i<30&&store.data.futureBotAppendPrompt!==previousAppend;i++)await new Promise(resolve=>setTimeout(resolve,100));
          ui!.appendPromptSetting&&=store.data.futureBotAppendPrompt===previousAppend&&futureFixture.appendPrompt===updatedAppend;
          const restoredFixture=await store.addBot('Restored default fixture','#123abd','',{modelKey:creationModel.key,thinking:creationThinking});
          ui!.appendPromptSetting&&=restoredFixture.appendPrompt===previousAppend;
          await engine.prepareBotDeletion(restoredFixture.id);engine.forgetBot(restoredFixture.id);await store.transaction(() => {store.data.bots=store.data.bots.filter(bot=>bot.id!==restoredFixture.id);store.data.activeBotId=chief.id;});
          await win.webContents.executeJavaScript("document.querySelector('#modal .dialog-header button').click()");
          const {questionUiSmoke}=await import('./smoke/ui-qna-smoke.js');
          Object.assign(ui!,await questionUiSmoke(engine,win,chief.id,worker.id,{action,shot,publish:view=>{smokePreviewOverride=view;emit('app:view',view);}}));
          const {historyUiSmoke}=await import('./smoke/ui-history-smoke.js');smokePreviewOverride=null;
          Object.assign(ui!,await historyUiSmoke(engine,store,win,app.getPath('userData'),{action,shot,publish:view=>emit('app:view',view)}));
          const {historyPagingUiSmoke}=await import('./smoke/ui-history-paging-smoke.js');
          Object.assign(ui!,await historyPagingUiSmoke(engine,store,win,app.getPath('userData'),{action,publish:view=>emit('app:view',view)}));
          const {collaborationUiSmoke}=await import('./smoke/ui-collaboration-smoke.js');
          Object.assign(ui!,await collaborationUiSmoke(engine,store,win,{action,shot,publish:view=>emit('app:view',view)}));
          const {chiefUiSmoke}=await import('./smoke/ui-chief-smoke.js');
          Object.assign(ui!,await chiefUiSmoke(engine,store,win,{action,publish:view=>emit('app:view',view)}));
          const {resourcesUiSmoke}=await import('./smoke/ui-resources-smoke.js');
          Object.assign(ui!,await resourcesUiSmoke(engine,store,win,{action,shot,publish:view=>emit('app:view',view)}));
          const {sidebarModelUiSmoke}=await import('./smoke/ui-sidebar-model-smoke.js');
          Object.assign(ui!,await sidebarModelUiSmoke(engine,store,win,{action,publish:view=>emit('app:view',view)}));
          const {featureUiSmoke}=await import('./smoke/ui-feature-smoke.js');
          Object.assign(ui!,await featureUiSmoke(engine,store,win,app.getPath('userData'),{action,confirmRestore:confirmKoofrRestore,shot,publish:view=>emit('app:view',view)},auth));
          const {appUpdateUiSmoke}=await import('./smoke/ui-app-update-smoke.js');
          Object.assign(ui!,await appUpdateUiSmoke(win,{version:app.getVersion(),get:()=>appUpdater,set:value=>{appUpdater=value;},emit:state=>emit('app:release-update',state),shot}));
          const {appearanceUiSmoke}=await import('./smoke/ui-appearance-smoke.js');
          Object.assign(ui!,await appearanceUiSmoke(engine,store,win,{shot,publish:view=>emit('app:view',view)}));
          const {avatarUiSmoke}=await import('./smoke/ui-avatar-smoke.js');
          Object.assign(ui!,await avatarUiSmoke(engine,store,win,{action,shot,publish:view=>emit('app:view',view)}));
          const {mediaSkillsUiSmoke}=await import('./smoke/ui-media-skills-smoke.js');
          Object.assign(ui!,await mediaSkillsUiSmoke(engine,store,win,app.getPath('userData'),{action,shot,publish:view=>emit('app:view',view)}));
          const {documentsUiSmoke}=await import('./smoke/ui-documents-smoke.js');
          Object.assign(ui!,await documentsUiSmoke(engine,store,win,app.getPath('userData'),{action,shot,publish:view=>emit('app:view',view)}));
          const {docfooUiSmoke}=await import('./smoke/ui-docfoo-smoke.js');
          Object.assign(ui!,await docfooUiSmoke(engine,store,win,app.getPath('userData'),{action,shot,publish:view=>emit('app:view',view)}));
          smokePreviewOverride=null;await action('activate',{botId:chief.id});
          const failureHost=await engine.getHost(chief.id),originalFailurePrompt=failureHost.session.prompt;
          const failedQuery='FAILED_TURN_UI_FIXTURE',failedAt=Date.now();
          failureHost.session.prompt=async text=>{
            const user={role:'user' as const,content:text,timestamp:failedAt};
            const assistant={role:'assistant' as const,content:[{type:'text' as const,text:'Partial failed answer should disappear'}],api:'openai-completions' as const,provider:'openai',model:'smoke-fixture',usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}},stopReason:'error' as const,errorMessage:'UI fixture failure',timestamp:failedAt+1};
            failureHost.session.agent.state.messages.push(user,assistant);
            failureHost.session.sessionManager.appendMessage(user);
            failureHost.session.sessionManager.appendMessage(assistant);
          };
          try{
            emit('app:view',engine.snapshot());
            await win.webContents.executeJavaScript("document.getElementById('toast').classList.add('hidden')");
            await action('chat:send',{botId:chief.id,text:failedQuery});
            ui!.failedTurnHidden=false;
            for(let i=0;i<35;i++){
              ui!.failedTurnHidden=await win.webContents.executeJavaScript(`(()=>{const chat=document.getElementById('transcript'),toast=document.getElementById('toast');return !chat.textContent.includes(${JSON.stringify(failedQuery)})&&!chat.textContent.includes('Partial failed answer')&&!chat.querySelector('.error-message,.error-technical')&&!toast.classList.contains('hidden')&&toast.textContent.includes('UI fixture failure')})()`) as boolean;
              if(ui!.failedTurnHidden)break;await new Promise(resolve=>setTimeout(resolve,100));
            }
            ui!.failedTurnHidden&&=store.bot(chief.id).hiddenTurnTimes?.includes(failedAt)===true&&!store.bot(chief.id).summary.includes('Partial failed answer');
            engine.resetBot(chief.id);const reopened=await engine.getHost(chief.id);
            const visible=engine.snapshot().views.find(v=>v.bot.id===chief.id)?.messages??[];
            ui!.failedTurnHidden&&=reopened.session.messages.some(message=>message.role==='user'&&message.timestamp===failedAt)&&!visible.some(message=>message.text.includes(failedQuery)||message.text.includes('Partial failed answer'));
            const originalAbortPrompt=reopened.session.prompt,abortAt=Date.now()+1,abortQuery='STOPPED_TURN_UI_FIXTURE';
            reopened.session.prompt=async text=>{
              const user={role:'user' as const,content:text,timestamp:abortAt};
              const assistant={role:'assistant' as const,content:[{type:'text' as const,text:'Unfinished stopped draft'}],api:'openai-completions' as const,provider:'openai',model:'smoke-fixture',usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}},stopReason:'aborted' as const,errorMessage:'This operation was aborted',timestamp:abortAt+1};
              reopened.session.agent.state.messages.push(user,assistant);
              reopened.session.sessionManager.appendMessage(user);reopened.session.sessionManager.appendMessage(assistant);
              engine.stop(chief.id);
            };
            try{
              await win.webContents.executeJavaScript("document.getElementById('toast').classList.add('hidden')");
              await action('chat:send',{botId:chief.id,text:abortQuery});
              let abortRetained=false;
              for(let i=0;i<35;i++){
                abortRetained=await win.webContents.executeJavaScript(`(()=>{const chat=document.getElementById('transcript');return chat.textContent.includes(${JSON.stringify(abortQuery)})&&chat.textContent.includes('Unfinished stopped draft')&&document.getElementById('stop').classList.contains('hidden')})()`) as boolean;
                if(abortRetained)break;await new Promise(resolve=>setTimeout(resolve,100));
              }
              ui!.failedTurnHidden&&=abortRetained&&!store.bot(chief.id).hiddenTurnTimes?.includes(abortAt)&&store.bot(chief.id).summary.includes('Unfinished stopped draft');
              const hiddenBefore=store.bot(chief.id).hiddenTurnTimes?.length??0;
              reopened.session.prompt=async()=>{throw new Error('UI preflight failure');};
              await win.webContents.executeJavaScript("document.getElementById('toast').classList.add('hidden')");
              await action('chat:send',{botId:chief.id,text:'PREFLIGHT_FIXTURE'});
              let preflightNotice=false;
              for(let i=0;i<35;i++){
                preflightNotice=await win.webContents.executeJavaScript("!document.getElementById('toast').classList.contains('hidden')&&document.getElementById('toast').textContent.includes('UI preflight failure')") as boolean;
                if(preflightNotice)break;await new Promise(resolve=>setTimeout(resolve,100));
              }
              ui!.failedTurnHidden&&=preflightNotice&&(store.bot(chief.id).hiddenTurnTimes?.length??0)===hiddenBefore;
            }finally{reopened.session.prompt=originalAbortPrompt;}
          }finally{failureHost.session.prompt=originalFailurePrompt;}
        }
        const file=path.join(app.getPath("userData"),"smoke.png");
        try{let image;try{image=await win.capturePage();}catch{image=await win.webContents.capturePage();}writeFileSync(file,image.toPNG());if(uiSmoke)console.log("PIKINS_UI_SHOT",file);}catch{}
        console.log("PIKINS_SMOKE_READY",JSON.stringify({...result,appearanceBridge,isolated,roles,encrypted,browserIsolated,shielded,routinesPaused,workspaceRouted,pluginsVisible,officialLogo,ui,live,plaintextAuth:existsSync(path.join(app.getPath("userData"),"pi","auth.json"))}));
        app.exit(result.bots>0&&result.preload==="object"&&result.pluginsOpen&&isolated&&roles&&encrypted!==false&&browserIsolated&&shielded&&routinesPaused&&workspaceRouted&&(!composioSmoke||(pluginsVisible&&officialLogo))&&(!uiSmoke||(ui?.dragDrop&&ui.themedDialogs&&ui.modelOverrides&&ui.catalogueRefresh&&ui.koofrSettings&&ui.koofrConfirmation&&ui.koofrWorker&&ui.restoreLifecycle&&ui.docfoo&&ui.appearanceThemes&&ui.fontSlider&&ui.providerLogos&&ui.stateAnimations&&ui.peerCommunication&&ui.mentions&&ui.collaborationHistory&&ui.collaborationStop&&ui.chiefHub&&ui.undo&&ui.compaction&&ui.clearRemoved&&ui.sessionControls&&ui.completedReplies&&ui.replyArrival&&ui.qna&&ui.markdown&&ui.sanitized&&ui.quietTools&&ui.cleanChat&&ui.failedTurnHidden&&ui.teammateStyle&&ui.settingsTabs&&ui.appendPromptSetting&&ui.theater&&ui.previewLive&&ui.previewRestored&&ui.modalShielded&&ui.avatar&&ui.avatarVariety&&ui.hiddenScrollbar&&ui.creationAnimated&&ui.unsafeLinkBlocked&&ui.stableMessages&&ui.stablePreview&&ui.realStatus&&ui.botSwitch&&ui.routinesVisible&&ui.desktopPreview&&ui.fullZoom&&ui.frameOpens&&ui.sideIconActive&&ui.emptyPlaceholder&&ui.statusWaitElapsed&&ui.singleSpaceButton&&ui.formsPolished&&ui.composerPolished&&ui.themeSurfaces&&ui.activityQuiet&&ui.workspaceStrip&&ui.responseOptions&&ui.gentleContrast&&ui.sendStopSwap&&ui.sessionStats&&ui.routineMarker&&ui.creationSelection&&ui.workspaceOpen&&ui.approvalControls&&ui.quietApprovals))&&(!liveSmoke||(live?.replyMatched&&live.delegationWorked&&live.helpRouted&&live.statusObserved&&live.tokens>0))?0:1);
      }finally{fixture.close();}
    })().catch(async e=>{await engine.marimo.shutdown();console.error("PIKINS_SMOKE_FAILED",redactSecrets(e instanceof Error?e.stack??e.message:error(e)));app.exit(1);});},2000);
  });
  await win.loadFile(path.join(dirname,"../renderer/index.html"));
  if(startupSmoke)await startupFixture!.checkPendingReadiness(win,action);
  await acknowledgeAppUpdate(root,app.getVersion());
  launchReady=true;startupReadiness.complete();publish();scheduler.start();setInterval(()=>engine.sweep(),5_000).unref();
  void engine.startOptionalServices();void composio.initializeEnvironment();
}
if(!smoke&&!startupWindow&&!app.requestSingleInstanceLock())app.quit();
else {app.on("second-instance",showMainWindow);app.on('activate',showMainWindow);app.whenReady().then(launch).catch(async failure=>{
  startupReadiness.fail(failure);
  appTray?.dispose();
  const theme=store?.data.appearance.theme??'dark',message=redactSecrets(error(failure));
  if(smoke){console.error('PIKINS_SMOKE_STARTUP_FAILED',message);await engine?.marimo?.shutdown();app.exit(1);return;}
  const errorWindow=new BrowserWindow({width:600,height:330,minWidth:480,minHeight:260,frame:false,icon:appIcon,backgroundColor:APPEARANCE_CANVAS[theme],autoHideMenuBar:true,webPreferences:{contextIsolation:true,sandbox:true,nodeIntegration:false,webSecurity:true}});
  (win??startupWindow)?.destroy();errorWindow.webContents.setWindowOpenHandler(()=>({action:'deny'}));errorWindow.webContents.on('will-navigate',event=>event.preventDefault());
  await errorWindow.loadFile(path.join(dirname,'../renderer/startup-error.html'),{query:{theme,message}}).catch(()=>app.quit());
});app.on("window-all-closed",()=>app.quit());}
