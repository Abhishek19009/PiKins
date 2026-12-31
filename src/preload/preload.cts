import { contextBridge, ipcRenderer } from "electron";
import type { WindowState, DialogRequest } from "../shared/contracts/ipc.js";
import type { SpeechShortcut } from '../shared/speech/speech.js';
import type { AppShortcut } from '../shared/app/app-shortcuts.js';
import type { AppUpdateState } from '../shared/app/app-update.js';
contextBridge.exposeInMainWorld("pikins", {
  action: (name: string, payload?: unknown) => ipcRenderer.invoke("app:action", name, payload),
  onWindowState: (listener: (state: WindowState) => void) => {const cb=(_event:unknown,state:WindowState)=>listener(state);ipcRenderer.on("app:window-state",cb);return()=>ipcRenderer.off("app:window-state",cb);},
  onReleaseUpdate: (listener: (state: AppUpdateState) => void) => {const cb=(_event:unknown,state:AppUpdateState)=>listener(state);ipcRenderer.on('app:release-update',cb);return()=>ipcRenderer.off('app:release-update',cb);},
  onUpdate: (listener: (view: unknown) => void) => {const cb=(_event:unknown,view:unknown)=>listener(view);ipcRenderer.on("app:update",cb);return()=>ipcRenderer.off("app:update",cb);},
  onView: (listener: (view: unknown) => void) => {const cb=(_event:unknown,view:unknown)=>listener(view);ipcRenderer.on("app:view",cb);return()=>ipcRenderer.off("app:view",cb);},
  onBrowserLaunch: (listener:(botId:string)=>void) => {const cb=(_event:unknown,botId:string)=>listener(botId);ipcRenderer.on("app:browser-launch",cb);return()=>ipcRenderer.off("app:browser-launch",cb);},
  onBrowserPreviewClick: (listener:(botId:string)=>void) => {const cb=(_event:unknown,botId:string)=>listener(botId);ipcRenderer.on("app:browser-preview-click",cb);return()=>ipcRenderer.off("app:browser-preview-click",cb);},
  onDialog: (listener: (request: DialogRequest) => void) => {const cb=(_event:unknown,request:DialogRequest)=>listener(request);ipcRenderer.on("app:dialog",cb);return()=>ipcRenderer.off("app:dialog",cb);},
  onAppShortcut: (listener: (shortcut: AppShortcut) => void) => {const cb=(_event:unknown,shortcut:AppShortcut)=>listener(shortcut);ipcRenderer.on('app:shortcut',cb);return()=>ipcRenderer.off('app:shortcut',cb);},
  onSpeechShortcut: (listener: (shortcut: SpeechShortcut) => void) => {const cb=(_event:unknown,shortcut:SpeechShortcut)=>listener(shortcut);ipcRenderer.on('speech:shortcut',cb);return()=>ipcRenderer.off('speech:shortcut',cb);},
  onWarning: (listener: (text: string) => void) => {const cb=(_event:unknown,text:string)=>listener(text);ipcRenderer.on("app:warning",cb);return()=>ipcRenderer.off("app:warning",cb);},
  onAuthPrompt: (listener: (prompt: unknown) => void) => {const cb=(_event:unknown,prompt:unknown)=>listener(prompt);ipcRenderer.on("auth:prompt",cb);return()=>ipcRenderer.off("auth:prompt",cb);},
  onAuthEvent: (listener: (event: unknown) => void) => {const cb=(_event:unknown,event:unknown)=>listener(event);ipcRenderer.on("auth:event",cb);return()=>ipcRenderer.off("auth:event",cb);},
});
