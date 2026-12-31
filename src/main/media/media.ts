import { nativeImage } from 'electron';
import { Worker } from 'node:worker_threads';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, lstatSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { defineTool } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import { imageFormat } from './media-format.js';
import { fetchPublicImage } from './public-images.js';
import { scopedPath } from '../workspace/workspace.js';
import { IMAGE_MAX_COUNT, validImageRef, type ChatImage } from '../../shared/media/media.js';
import type { Bot } from '../../shared/contracts/ipc.js';
const cleanName=(value:string)=>value.replace(/[\x00-\x1f<>:"/\\|?*]/g,'_').slice(0,150)||'Image';
export class Media {
  private readonly root:string;
  private readonly refs=new WeakMap<object,ChatImage>();
  private codecQueue:Promise<void>=Promise.resolve();
  private readonly signalKeys=new WeakMap<AbortSignal,string>();
  private readonly conversions=new Map<string,Promise<Buffer>>();
  private readonly drafts=new Map<string,{count:number;at:number}>();
  constructor(dataRoot:string){this.root=path.join(dataRoot,'chat-images');mkdirSync(this.root,{recursive:true,mode:0o700});
    for(const name of readdirSync(this.root))if(/^[a-f0-9]{64}\.json$/.test(name)){try{const metadata=JSON.parse(readFileSync(path.join(this.root,name),'utf8'));if(metadata.persisted===false)this.removeFiles(name.slice(0,64));}catch{}}
  }
  private removeFiles(id:string):void {for(const suffix of ['json','preview','original'])rmSync(this.file(id,suffix),{force:true});this.drafts.delete(id);}
  private manifest(id:string,value:unknown):void {const file=this.file(id,'json'),temp=`${file}.${randomUUID()}.tmp`;writeFileSync(temp,JSON.stringify(value),{mode:0o600});renameSync(temp,file);}
  retain(image:ChatImage):void {if(!this.drafts.has(image.id))return;const saved=JSON.parse(readFileSync(this.file(image.id,'json'),'utf8'));if(!saved.persisted)this.manifest(image.id,{...saved,persisted:true});this.drafts.delete(image.id);}
  trackDraft(images:readonly ChatImage[]):void {for(const image of images){const draft=this.drafts.get(image.id);if(draft){draft.count++;draft.at=Date.now();}}}
  releaseDraft(images:readonly ChatImage[]):void {for(const image of images){const draft=this.drafts.get(image.id);if(draft&&--draft.count<=0)this.removeFiles(image.id);}}
  sweep(now=Date.now()):void {for(const [id,draft] of this.drafts)if(draft.count===0&&now-draft.at>30*60_000)this.removeFiles(id);}
  private file(id:string,suffix:string):string {if(!/^[a-f0-9]{64}$/.test(id))throw new Error('Invalid image ID.');const file=path.join(this.root,`${id}.${suffix}`);if(existsSync(file)&&lstatSync(file).isSymbolicLink())throw new Error('Image links are not permitted.');return file;}
  private converted(bytes:Buffer,preview:boolean,signal?:AbortSignal):Promise<Buffer> {
    if(signal&&!this.signalKeys.has(signal))this.signalKeys.set(signal,randomUUID());
    const format=imageFormat(bytes),key=createHash('sha256').update(bytes).digest('hex')+String(preview)+(signal?this.signalKeys.get(signal):''),existing=this.conversions.get(key);if(existing)return existing;
    const pending=this.codecQueue.then(async()=>{if(signal?.aborted)throw new Error('Image sharing cancelled.');const worker=new Worker(new URL('./media-worker.js',import.meta.url));
      try{return await new Promise<Buffer>((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('Image decoding timed out.')),30000),abort=()=>reject(new Error('Image sharing cancelled.'));signal?.addEventListener('abort',abort,{once:true});const done=(error?:Error,data?:Buffer)=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);error?reject(error):resolve(data!);};
        worker.once('error',error=>done(error));worker.once('exit',code=>{if(code!==0)done(new Error('Image decoder stopped.'));});worker.once('message',(message:{error?:string;data?:string})=>message.error||!message.data?done(new Error(message.error||'Image decoding failed.')):done(undefined,Buffer.from(message.data,'base64')));
        const copy=new Uint8Array(bytes);worker.postMessage({bytes:copy,width:format.width,height:format.height,preview},[copy.buffer]);
      });}finally{await worker.terminate();}
    });this.codecQueue=pending.then(()=>{},()=>{});this.conversions.set(key,pending);void pending.finally(()=>{if(this.conversions.get(key)===pending)this.conversions.delete(key);}).catch(()=>{});return pending;
  }
  async put(bytes:Buffer,name='Image',extra:Pick<ChatImage,'source'|'capturedAt'>={},persistent=true,signal?:AbortSignal):Promise<ChatImage> {
    const format=imageFormat(bytes),id=createHash('sha256').update(bytes).digest('hex');
    const thumbnail=format.mimeType==='image/webp'&&!existsSync(this.file(id,'preview'))?await this.converted(bytes,true,signal):undefined;
    if(signal?.aborted)throw new Error('Image sharing cancelled.');return this.materialize(bytes,name,extra,persistent,thumbnail);
  }
  private materialize(bytes:Buffer,name='Image',extra:Pick<ChatImage,'source'|'capturedAt'>={},persistent=true,convertedThumbnail?:Buffer):ChatImage {
    const format=imageFormat(bytes),id=createHash('sha256').update(bytes).digest('hex'),file=this.file(id,'original');
    if(!existsSync(file)||!existsSync(this.file(id,'preview'))){
      const image=format.mimeType==='image/webp'?convertedThumbnail?nativeImage.createFromBuffer(convertedThumbnail):undefined:nativeImage.createFromBuffer(bytes);
      if(image?.isEmpty())throw new Error('Could not decode this image.');
      const temp=`${file}.${randomUUID()}.tmp`;writeFileSync(temp,bytes,{mode:0o600});renameSync(temp,file);
      if(image){const size=image.getSize(),ratio=Math.min(1,560/Math.max(size.width,size.height)),thumbnail=image.resize({width:Math.max(1,Math.round(size.width*ratio)),height:Math.max(1,Math.round(size.height*ratio)),quality:'good'}).toPNG();writeFileSync(this.file(id,'preview'),thumbnail,{mode:0o600});}
    }
    const ref={id,name:cleanName(name),...format,bytes:bytes.length,...extra};
    if(!existsSync(this.file(id,'json'))){this.manifest(id,{id,name:ref.name,...format,bytes:bytes.length,persisted:persistent});if(!persistent)this.drafts.set(id,{count:0,at:Date.now()});}
    if(persistent)this.retain(ref);
    return ref;
  }
  fromContent(part:{data:string;mimeType:string},persistent=true):ChatImage|undefined {
    const cached=this.refs.get(part);if(cached&&existsSync(this.file(cached.id,'original'))){if(persistent)this.retain(cached);return cached;}
    try {const bytes=Buffer.from(part.data,'base64'),id=createHash('sha256').update(bytes).digest('hex'),manifest=this.file(id,'json');
      const saved=existsSync(manifest)?JSON.parse(readFileSync(manifest,'utf8')):undefined;
      const result=validImageRef(saved)&&saved.id===id&&existsSync(this.file(id,'preview'))?saved:this.materialize(bytes,`Attached image.${part.mimeType==='image/jpeg'?'jpg':part.mimeType.split('/')[1]??'png'}`,{},persistent);if(persistent)this.retain(result);this.refs.set(part,result);return result;}catch{return undefined;}
  }
  storedFigure(id:string):{bytes:Buffer;file:string} {
    const ref:unknown=JSON.parse(readFileSync(this.file(id,'json'),'utf8'));
    if(!validImageRef(ref)||ref.id!==id)throw new Error('Restored figure is unavailable.');
    const file=this.file(id,'original'),bytes=readFileSync(file);imageFormat(bytes);
    if(bytes.length!==ref.bytes)throw new Error('Restored figure is corrupt.');
    return {bytes,file};
  }
  read(image:ChatImage,preview=false):Buffer {if(!validImageRef(image))throw new Error('Invalid image.');return readFileSync(this.file(image.id,preview?'preview':'original'));}
  async displayData(image:ChatImage,preview=false):Promise<{data:string;mimeType:string}>{if(preview&&!existsSync(this.file(image.id,'preview'))){const converted=await this.converted(this.read(image),true);if(!existsSync(this.file(image.id,'original')))throw new Error('Image draft was discarded.');writeFileSync(this.file(image.id,'preview'),nativeImage.createFromBuffer(converted).toPNG(),{mode:0o600});}return {data:this.read(image,preview).toString('base64'),mimeType:preview?'image/png':image.mimeType};}
  async clipboardImage(image:ChatImage){const bytes=this.read(image);return nativeImage.createFromBuffer(image.mimeType==='image/webp'?await this.converted(bytes,false):bytes);}
  sharingTool(bot:Bot,docfooFigure?:(url:string)=>{bytes:Buffer;name:string}|undefined){return defineTool({name:'share_images',label:'Share images in chat',description:'Show real images inline in this chat. Provide public http(s) image URLs, exact DocFoo figure file URLs returned to you by ask_bot, or image paths relative to your selected workspace. Downloads are validated and stored locally; no browser cookies or credentials. Use screenshot with share:true for a webpage capture. Never claim an image was shared unless this tool succeeds.',parameters:Type.Object({images:Type.Array(Type.Object({url:Type.Optional(Type.String()),path:Type.Optional(Type.String()),caption:Type.Optional(Type.String({maxLength:150}))}),{minItems:1,maxItems:IMAGE_MAX_COUNT})}),execute:async(_id,p,signal)=>{
    const images:ChatImage[]=[];
    try {for(const item of p.images){if(signal?.aborted)throw new Error('Image sharing cancelled.');if(!!item.url===!!item.path)throw new Error('Give each image either a public URL or a workspace-relative path.');
      if(item.url){const figure=/^file:/i.test(item.url)?docfooFigure?.(item.url):undefined;
        if(/^file:/i.test(item.url)&&!figure)throw new Error('Only DocFoo figure URLs returned to this bot can be shared without a workspace.');
        const bytes=figure?.bytes??await fetchPublicImage(item.url,signal);if(signal?.aborted)throw new Error('Image sharing cancelled.');const url=new URL(item.url);images.push(await this.put(bytes,item.caption||figure?.name||path.basename(url.pathname)||'Web image',{source:figure?'DocFoo evidence':url.origin+url.pathname},false,signal));}
      else {if(!bot.workspace)throw new Error('Select a workspace before sharing a local output.');const file=scopedPath(bot.workspace,item.path!);if(lstatSync(file).size>10_000_000)throw new Error('Images must be at most 10 MB.');images.push(await this.put(readFileSync(file),item.caption||path.basename(file),{},false,signal));}
      this.trackDraft([images[images.length-1]!]);
    }
    if(signal?.aborted)throw new Error('Image sharing cancelled.');for(const image of images)this.retain(image);return {content:[{type:'text' as const,text:`Shared ${images.length} image${images.length===1?'':'s'} in chat.`}],details:{chatImages:images}};
    }catch(error){this.releaseDraft(images);throw error;}
  }});}
}
