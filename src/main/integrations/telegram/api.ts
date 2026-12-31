import { attachmentMaxBytes } from '../../../shared/media/attachments.js';
import { imageFormat } from '../../media/media-format.js';

export interface TelegramUser { id:number; is_bot?:boolean; first_name:string; last_name?:string; username?:string; }
export interface TelegramFile { file_id:string; file_size?:number; file_path?:string; file_name?:string; mime_type?:string; }
export interface TelegramMessage {
  message_id:number; date:number; from?:TelegramUser; chat:{id:number;type:string};
  text?:string; caption?:string; photo?:TelegramFile[]; document?:TelegramFile;
  media_group_id?:string; reply_to_message?:{message_id:number};
}
export interface TelegramUpdate { update_id:number; message?:TelegramMessage; callback_query?:{id:string;from:TelegramUser;data?:string;message?:TelegramMessage}; }
export interface UploadOptions { kind:'document'|'photo'; caption?:string; }
export interface TelegramApi {
  call<T>(method:string,payload?:Record<string,unknown>,signal?:AbortSignal):Promise<T>;
  download(file:TelegramFile,name:string,signal?:AbortSignal):Promise<Buffer>;
  upload(chatId:number,name:string,bytes:Buffer,signal?:AbortSignal,options?:UploadOptions):Promise<void>;
}
export class TelegramApiError extends Error {
  constructor(public code:number,public retryAfter=0){super(code===401?'Telegram token was rejected. Configure a new token.':code===409?'This bot is already connected elsewhere (or has a webhook). Stop the other connection first.':code===429?'Telegram rate limit reached. Retrying shortly.':`Telegram request failed (${code}).`);}
}
export const DOWNLOAD_MAX_BYTES=20_000_000;
export class BotApi implements TelegramApi {
  constructor(private token:string,private fetcher:typeof fetch=fetch){}
  async call<T>(method:string,payload:Record<string,unknown>={},signal?:AbortSignal):Promise<T>{
    let response:Response;
    try{response=await this.fetcher(`https://api.telegram.org/bot${this.token}/${method}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload),signal:signal?AbortSignal.any([signal,AbortSignal.timeout(method==='getUpdates'?40000:20000)]):AbortSignal.timeout(20000),redirect:'error'});}
    catch{if(signal?.aborted)throw new Error('Telegram connection stopped.');throw new Error('Cannot reach Telegram. Check your connection.');}
    const value=await response.json().catch(()=>null) as {ok?:boolean;result:T;error_code?:number;parameters?:{retry_after?:number}}|null;
    if(!response.ok||!value?.ok)throw new TelegramApiError(value?.error_code??response.status,value?.parameters?.retry_after??0);
    return value.result;
  }
  async download(file:TelegramFile,name:string,signal?:AbortSignal):Promise<Buffer>{
    const max=Math.min(DOWNLOAD_MAX_BYTES,attachmentMaxBytes(name));
    if(file.file_size!==undefined&&file.file_size>max)throw new Error(`${name} is too large (maximum ${max/1_000_000} MB).`);
    const info=await this.call<TelegramFile>('getFile',{file_id:file.file_id},signal);
    if(!info.file_path||!/^[-\w./]+$/.test(info.file_path)||info.file_path.split('/').includes('..'))throw new Error('Telegram returned an invalid file reference.');
    if(info.file_size!==undefined&&info.file_size>max)throw new Error(`${name} is too large (maximum ${max/1_000_000} MB).`);
    let response:Response;
    try{response=await this.fetcher(`https://api.telegram.org/file/bot${this.token}/${info.file_path}`,{signal:signal?AbortSignal.any([signal,AbortSignal.timeout(60000)]):AbortSignal.timeout(60000),redirect:'error'});}catch{throw new Error('Could not download the attachment from Telegram.');}
    if(!response.ok||!response.body)throw new Error('Could not download the attachment from Telegram.');
    const reader=response.body.getReader(),parts:Buffer[]=[];let size=0;
    try{while(true){const result=await reader.read();if(result.done)break;size+=result.value.length;if(size>max)throw new Error(`${name} exceeds the attachment size limit.`);parts.push(Buffer.from(result.value));}}finally{await reader.cancel().catch(()=>{});}
    return Buffer.concat(parts);
  }
  async upload(chatId:number,name:string,bytes:Buffer,signal?:AbortSignal,options?:UploadOptions):Promise<void>{
    const photo=options?.kind==='photo';
    if(bytes.length>50_000_000)throw new Error(`${name} exceeds Telegram’s 50 MB upload limit.`);
    if(photo&&!telegramPhoto(bytes))throw new Error('Figure exceeds Telegram’s photo limits. Send the original as a document.');
    const form=new FormData();form.set('chat_id',String(chatId));form.set(photo?'photo':'document',new Blob([new Uint8Array(bytes)],{type:photo?imageFormat(bytes).mimeType:'application/octet-stream'}),name);
    if(options?.caption)form.set('caption',options.caption);
    let response:Response;
    try{response=await this.fetcher(`https://api.telegram.org/bot${this.token}/${photo?'sendPhoto':'sendDocument'}`,{method:'POST',body:form,signal:signal?AbortSignal.any([signal,AbortSignal.timeout(90000)]):AbortSignal.timeout(90000),redirect:'error'});}catch{throw new Error('File delivery was interrupted. The file remains in PiKins.');}
    const value=await response.json().catch(()=>null) as {ok?:boolean;error_code?:number;parameters?:{retry_after?:number}}|null;
    if(!response.ok||!value?.ok)throw new TelegramApiError(value?.error_code??response.status,value?.parameters?.retry_after??0);
  }
}
export function telegramPhoto(bytes:Buffer):boolean {
  if(bytes.length>10_000_000)return false;
  const {width,height}=imageFormat(bytes);
  return width+height<=10000&&Math.max(width,height)/Math.min(width,height)<=20;
}
export function messageChunks(text:string,max=3800):string[]{
  const points=Array.from(text||'No response.'),result:string[]=[];
  while(points.length){let count=0,end=0;while(end<points.length&&count+points[end]!.length<=max)count+=points[end++]!.length;result.push(points.splice(0,end).join(''));}
  return result;
}
