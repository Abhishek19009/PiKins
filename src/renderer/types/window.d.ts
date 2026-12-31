import type { AppView, AppUpdate, AuthPromptInfo, AuthEventInfo, WindowState, DialogRequest } from "../../shared/contracts/ipc.js";
import type { SpeechShortcut } from '../../shared/speech/speech.js';
import type { AppShortcut } from '../../shared/app/app-shortcuts.js';
import type { AppUpdateState } from '../../shared/app/app-update.js';
declare global {interface Window { pikins: {
  action(name:string,payload?:unknown):Promise<unknown>;
  onWindowState(listener:(state:WindowState)=>void):()=>void;
  onUpdate(cb:(view:AppUpdate)=>void):()=>void;
  onReleaseUpdate(cb:(state:AppUpdateState)=>void):()=>void;
  onView(cb:(view:AppView)=>void):()=>void;
  onBrowserLaunch(cb:(botId:string)=>void):()=>void;
  onBrowserPreviewClick(cb:(botId:string)=>void):()=>void;
  onDialog(cb:(request:DialogRequest)=>void):()=>void;
  onSpeechShortcut(cb:(shortcut:SpeechShortcut)=>void):()=>void;
  onAppShortcut(cb:(shortcut:AppShortcut)=>void):()=>void;
  onWarning(cb:(text:string)=>void):()=>void;
  onAuthPrompt(cb:(prompt:AuthPromptInfo)=>void):()=>void;
  onAuthEvent(cb:(event:AuthEventInfo)=>void):()=>void;
};}}
export {};
