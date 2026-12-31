import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Message } from '../../../shared/contracts/ipc.js';
import type { ChatFile } from '../../../shared/media/chat-files.js';
import type { ChatImage } from '../../../shared/media/media.js';
import type { Encryption } from './storage.js';
import type { TelegramEntity } from './format.js';

export type SyncPart = {kind:'text';text:string;entities:TelegramEntity[]} |
  {kind:'file';id:string;name:string} | {kind:'image';id:string;name:string} |
  {kind:'figure';queryId:string;path:string;caption:string};
export interface SyncItem { key:string; botId:string; parts:SyncPart[]; cursor:number; attempting?:boolean; }
export interface SyncData { version:1; connectionId?:string; pending:SyncItem[]; seen:string[]; }
export interface SyncStore { read():SyncData|undefined; save(data:SyncData|undefined):void; }
const empty=():SyncData=>({version:1,pending:[],seen:[]});
const MAX_BYTES=32*1024*1024,MAX_PENDING=4096,MAX_SEEN=50000;

export function syncMessageKey(botId:string,message:Message):string {
  return createHash('sha256').update(JSON.stringify([botId,message.role,message.docfooQueryId??(message.id?.endsWith(':question')?message.id:message.time??message.id),message.text,
    message.docfooQueryId,(message.files??[]).map(file=>file.id),(message.images??[]).map(image=>image.id)])).digest('hex');
}
export function syncArtifactsKey(botId:string,ref:ChatFile|ChatImage):string {
  return createHash('sha256').update(`${botId}:attachment:${ref.id}`).digest('hex');
}

export class TelegramSyncStorage implements SyncStore {
  private directory:string;
  private file:string;
  constructor(root:string,private encryption:Encryption){this.directory=path.join(root,'telegram');this.file=path.join(this.directory,'sync.dpapi');}
  private check():void {
    if(existsSync(this.directory)&&lstatSync(this.directory).isSymbolicLink())throw new Error('Telegram sync directory cannot be a link.');
    if(existsSync(this.file)&&(lstatSync(this.file).isSymbolicLink()||lstatSync(this.file).size>MAX_BYTES))throw new Error('Unsafe Telegram sync file.');
  }
  read():SyncData|undefined {
    this.check();if(!existsSync(this.file))return;
    if(!this.encryption.available())throw new Error('OS secure storage is unavailable. Telegram chat sync stays paused.');
    const data=JSON.parse(this.encryption.decrypt(readFileSync(this.file))) as SyncData;
    if(data.version!==1||!Array.isArray(data.pending)||data.pending.length>MAX_PENDING||!Array.isArray(data.seen)||data.seen.length>MAX_SEEN||
      data.connectionId!==undefined&&typeof data.connectionId!=='string'||data.seen.some(key=>typeof key!=='string'||!/^\w{64}$/.test(key))||
      data.pending.some(item=>!item||typeof item.key!=='string'||!/^\w{64}$/.test(item.key)||typeof item.botId!=='string'||!Array.isArray(item.parts)||!Number.isSafeInteger(item.cursor)||item.cursor<0||item.cursor>item.parts.length||item.parts.some(part=>!validPart(part))))throw new Error('Telegram sync data is invalid. Disconnect and pair again.');
    return data;
  }
  save(data:SyncData|undefined):void {
    this.check();if(!data){rmSync(this.file,{force:true});return;}
    if(!this.encryption.available())throw new Error('OS secure storage is unavailable. Telegram chat sync stays paused.');
    const json=JSON.stringify(data);if(Buffer.byteLength(json)>MAX_BYTES-4096)throw new Error('Telegram sync queue is full. Resume Telegram or disconnect to clear it.');
    mkdirSync(this.directory,{recursive:true,mode:0o700});const temp=this.file+'.'+randomUUID()+'.tmp';
    try{writeFileSync(temp,this.encryption.encrypt(json),{mode:0o600,flag:'wx',flush:true});renameSync(temp,this.file);}finally{rmSync(temp,{force:true});}
  }
}
function validPart(part:SyncPart):boolean {
  if(!part||typeof part!=='object')return false;
  if(part.kind==='text')return typeof part.text==='string'&&part.text.length<=4096&&Array.isArray(part.entities);
  if(part.kind==='file'||part.kind==='image')return typeof part.id==='string'&&typeof part.name==='string';
  return part.kind==='figure'&&typeof part.queryId==='string'&&typeof part.path==='string'&&typeof part.caption==='string';
}

export class TelegramSyncQueue {
  private data:SyncData;
  private seen:Set<string>;
  constructor(private storage?:SyncStore){this.data=storage?.read()??empty();this.seen=new Set(this.data.seen);}
  get size():number{return this.data.pending.length;}
  get first():SyncItem|undefined{return this.data.pending[0];}
  bind(connectionId:string):void {
    if(this.data.connectionId===connectionId)return;
    const next={...empty(),connectionId};this.commit(next);
  }
  reset():void {this.storage?.save(undefined);this.data=empty();this.seen.clear();}
  has(key:string):boolean{return this.seen.has(key);}
  private commit(next:SyncData):void {this.storage?.save(next);this.data=next;this.seen=new Set(next.seen);}
  private remembered(keys:string[]):string[]{return [...new Set([...this.data.seen,...keys])].slice(-MAX_SEEN);}
  remember(keys:string[]):void {
    const fresh=keys.filter(key=>!this.seen.has(key));if(!fresh.length)return;
    this.commit({...this.data,seen:this.remembered(fresh)});
  }
  add(item:Omit<SyncItem,'cursor'>):boolean {
    if(this.has(item.key)||!item.parts.length)return false;
    if(this.size>=MAX_PENDING)throw new Error('Telegram sync queue is full. Resume Telegram to deliver waiting messages.');
    this.commit({...this.data,pending:[...this.data.pending,{...item,cursor:0}],seen:this.remembered([item.key])});return true;
  }
  attempting():void {
    const first=this.first;if(!first)return;
    this.commit({...this.data,pending:[{...first,attempting:true},...this.data.pending.slice(1)]});
  }
  advance():void {
    const first=this.first;if(!first)return;
    const next={...first,cursor:first.cursor+1,attempting:false};
    this.commit({...this.data,pending:next.cursor>=next.parts.length?this.data.pending.slice(1):[next,...this.data.pending.slice(1)]});
  }
  retry():void {
    const first=this.first;if(first)this.commit({...this.data,pending:[{...first,attempting:false},...this.data.pending.slice(1)]});
  }
}
