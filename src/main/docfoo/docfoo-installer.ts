import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { open, type ZipFile, type Entry } from 'yauzl';

export const DOCFOO_RELEASE_REPO = 'Abhishek19009/docfoo-cli';
const HOSTS = new Set(['api.github.com','github.com','release-assets.githubusercontent.com','objects.githubusercontent.com']);
export interface InstallProgress { phase: string; message: string; percent?: number; version?: string; }
interface ReleaseAsset { name: string; browser_download_url: string; digest?: string; size: number; }
export interface DocfooRelease { version: string; root: string; zip: ReleaseAsset; checksum: ReleaseAsset; }
export interface InstallerIO {
  release(signal: AbortSignal): Promise<DocfooRelease>;
  download(release: DocfooRelease, destination: string, signal: AbortSignal, progress: (percent: number) => void): Promise<string | void>;
  unpack(zip: string, destination: string, root: string, signal: AbortSignal): Promise<void>;
}
const required = ['docfoo.exe','docfoo-agent.exe','vcruntime140.dll','vcruntime140_1.dll','msvcp140.dll','msvcp140_1.dll'];

async function request(url: string, signal: AbortSignal, timeout = 120000): Promise<Response> {
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(timeout)]);
  for(let redirects=0;redirects<6;redirects++){
    const target=new URL(url);
    if(target.protocol!=='https:'||!HOSTS.has(target.hostname)||target.username||target.password)throw new Error('Unexpected DocFoo download location.');
    const response=await fetch(url,{signal:bounded,redirect:'manual',headers:{'User-Agent':'PiKins-DocFoo','Accept':'application/vnd.github+json','Cache-Control':'no-cache'}});
    if([301,302,303,307,308].includes(response.status)){
      const location=response.headers.get('location');await response.body?.cancel();if(!location)throw new Error('Invalid download redirect.');url=new URL(location,url).href;continue;
    }
    if(!response.ok){await response.body?.cancel();throw new Error(response.status===403||response.status===429?'GitHub is temporarily limiting downloads. Please try again later.':`DocFoo download failed (${response.status}). Please retry.`);}
    return response;
  }
  throw new Error('Too many download redirects.');
}
export function selectWindowsRelease(raw: unknown): DocfooRelease {
  const data=raw as {tag_name?:string;draft?:boolean;prerelease?:boolean;assets?:ReleaseAsset[]};
  if(!data||data.draft||data.prerelease||typeof data.tag_name!=='string'||!/^v?\d+\.\d+\.\d+(?:[.-][a-zA-Z0-9.-]+)?$/.test(data.tag_name))throw new Error('No compatible DocFoo release is available.');
  const version=data.tag_name.replace(/^v/,''),root=`docfoo-cli-${version}-windows-x64`;
  const assets=Array.isArray(data.assets)?data.assets:[],zip=assets.find(asset=>asset.name===`${root}.zip`),checksum=assets.find(asset=>asset.name===`${root}.zip.sha256`);
  if(!zip||!checksum||!Number.isSafeInteger(zip.size)||zip.size<1||zip.size>256*1024*1024)throw new Error('The latest release does not contain a supported Windows download.');
  for(const asset of [zip,checksum]){
    const expected=`https://github.com/${DOCFOO_RELEASE_REPO}/releases/download/${data.tag_name}/${asset.name}`;
    if(asset.browser_download_url!==expected)throw new Error('Unexpected DocFoo release asset location.');
  }
  if(zip.digest!==undefined&&!/^sha256:[a-f0-9]{64}$/.test(zip.digest))throw new Error('Invalid DocFoo release digest.');
  return {version,root,zip,checksum};
}
export async function downloadRelease(release: DocfooRelease, destination: string, signal: AbortSignal, progress: (percent: number) => void): Promise<string> {
  const checksumResponse=await request(release.checksum.browser_download_url,signal,30000);
  const text=await checksumResponse.text();if(text.length>1024)throw new Error('Invalid DocFoo checksum file.');
  const match=/^([a-f0-9]{64})\s+\*?([^\r\n]+)\s*$/i.exec(text.trim());
  if(!match||match[2]!==release.zip.name)throw new Error('Invalid DocFoo checksum file.');
  const expected=match[1]!.toLowerCase();
  if(release.zip.digest&&release.zip.digest!==`sha256:${expected}`)throw new Error('DocFoo release checksums disagree.');
  const response=await request(release.zip.browser_download_url,signal,900000);
  if(!response.body)throw new Error('Empty DocFoo download.');
  const file=createWriteStream(destination,{flags:'wx'}),hash=createHash('sha256');let bytes=0,last=-1;
  async function* chunks(){for await(const chunk of response.body as unknown as AsyncIterable<Uint8Array>){
    signal.throwIfAborted();bytes+=chunk.byteLength;
    if(bytes>release.zip.size)throw new Error('DocFoo download exceeded its expected size.');
    hash.update(chunk);const percent=Math.floor(bytes/release.zip.size*100);if(percent!==last){last=percent;progress(percent);}yield chunk;
  }}
  try { await pipeline(chunks(),file,{signal});if(bytes!==release.zip.size||hash.digest('hex')!==expected)throw new Error('DocFoo download could not be verified. Please retry.'); }
  catch(error){file.destroy();await rm(destination,{force:true});throw error;}
  return expected;
}

export async function unpackRelease(zip: string, destination: string, root: string, signal: AbortSignal): Promise<void> {
  const archive=await new Promise<ZipFile>((resolve,reject)=>open(zip,{lazyEntries:true,autoClose:false,strictFileNames:true,validateEntrySizes:true},(error,file)=>error?reject(error):resolve(file!)));
  const seen=new Set<string>();let total=0,count=0,active:Promise<void>=Promise.resolve(),removeAbort=()=>{};
  try { await new Promise<void>((resolve,reject)=>{
    let settled=false;const fail=(error:unknown)=>{if(!settled){settled=true;reject(error);}};
    const abort=()=>fail(new Error('DocFoo installation cancelled.'));signal.addEventListener('abort',abort,{once:true});removeAbort=()=>signal.removeEventListener('abort',abort);
    archive.once('error',fail);archive.once('end',()=>{signal.removeEventListener('abort',abort);if(!settled){settled=true;resolve();}});
    archive.on('entry',(entry:Entry)=>{active=(async()=>{
      signal.throwIfAborted();const name=entry.fileName;
      if(!name.startsWith(`${root}/`)||/[:\\\x00-\x1f]/.test(name)||name.split('/').some(part=>part==='.'||part==='..'))throw new Error('Unsafe file in DocFoo archive.');
      const rel=name.slice(root.length+1);if(!rel)return;
      if(++count>128||(total+=entry.uncompressedSize)>512*1024*1024||entry.uncompressedSize>256*1024*1024)throw new Error('DocFoo archive exceeds installation limits.');
      const mode=(entry.externalFileAttributes>>>16)&0xf000;
      if(mode===0xa000||entry.isEncrypted())throw new Error('Unsupported file in DocFoo archive.');
      if(name.endsWith('/')){await mkdir(path.join(destination,rel),{recursive:true});return;}
      const key=rel.toLowerCase();if(seen.has(key))throw new Error('Duplicate file in DocFoo archive.');seen.add(key);
      const target=path.join(destination,...rel.split('/'));await mkdir(path.dirname(target),{recursive:true});
      const stream=await new Promise<NodeJS.ReadableStream>((yes,no)=>archive.openReadStream(entry,(error,input)=>error?no(error):yes(input!)));
      await pipeline(stream,createWriteStream(target,{flags:'wx'}),{signal});
    })();void active.then(()=>{if(!settled)archive.readEntry();},fail);});
    if(signal.aborted)abort();else archive.readEntry();
  });
  for(const name of required){const file=await stat(path.join(destination,name));if(!file.isFile()||!file.size)throw new Error(`The DocFoo package is missing ${name}.`);}
  } finally { removeAbort();archive.close();await active.catch(()=>{}); }
}
const defaultIO:InstallerIO={release:async signal=>selectWindowsRelease(await(await request(`https://api.github.com/repos/${DOCFOO_RELEASE_REPO}/releases/latest`,signal,30000)).json()),download:downloadRelease,unpack:unpackRelease};

export async function latestDocfooRelease(signal:AbortSignal,io:InstallerIO=defaultIO):Promise<DocfooRelease> {return io.release(signal);}
export function docfooReleaseUpdate(release:DocfooRelease,installed:{version?:string;archiveSha256?:string}):boolean {
  const latestHash=release.zip.digest?.slice(7);
  if(latestHash)return latestHash!==installed.archiveSha256;
  return !!installed.version&&newerDocfooVersion(release.version,installed.version);
}
export function newerDocfooVersion(latest:string,current:string):boolean {
  const parse=(value:string)=>/^(\d+)\.(\d+)\.(\d+)$/.exec(value)?.slice(1).map(Number),next=parse(latest),prior=parse(current);
  if(!next||!prior)return false;
  for(let index=0;index<3;index++){if(next[index]!==prior[index])return next[index]!>prior[index]!;}return false;
}

export async function installDocfoo(options:{directory:string;signal:AbortSignal;progress:(value:InstallProgress)=>void;setup:(executable:string,signal:AbortSignal,progress:(text:string)=>void)=>Promise<void>;io?:InstallerIO;platform?:string;arch?:string}):Promise<{executable:string;version:string;archiveSha256?:string}> {
  if((options.platform??process.platform)!=='win32'||(options.arch??process.arch)!=='x64')throw new Error('This DocFoo release supports Windows x64. A compatible release is needed for this device.');
  const io=options.io??defaultIO,stage=path.join(options.directory,`.staging-${randomUUID()}`),payload=path.join(stage,'files');
  await mkdir(payload,{recursive:true});
  try {
    options.progress({phase:'finding',message:'Finding the latest DocFoo for your Windows PC…'});
    const release=await io.release(options.signal);options.signal.throwIfAborted();
    options.progress({phase:'downloading',message:'Downloading DocFoo…',version:release.version,percent:0});
    const zip=path.join(stage,'release.zip');
    const archiveSha256=await io.download(release,zip,options.signal,percent=>options.progress({phase:'downloading',message:'Downloading DocFoo…',version:release.version,percent}));
    if(archiveSha256!==undefined&&(typeof archiveSha256!=='string'||!/^[a-f0-9]{64}$/.test(archiveSha256)))throw new Error('Invalid verified DocFoo archive digest.');
    options.progress({phase:'unpacking',message:'Download verified. Installing DocFoo…',version:release.version});
    await io.unpack(zip,payload,release.root,options.signal);options.signal.throwIfAborted();
    options.progress({phase:'dependencies',message:'Getting the document reader ready. This first-time download can take a few minutes…',version:release.version});
    await options.setup(path.join(payload,'docfoo.exe'),options.signal,text=>{
      const values=[...text.matchAll(/(\d{1,3})%/g)],last=values.at(-1);const percent=last?Math.min(100,Number(last[1])):undefined;
      const component=/PDFium/i.test(text.slice(-500))?'PDF reader':/ONNX Runtime/i.test(text.slice(-500))?'document engine':'document reader';
      options.progress({phase:'dependencies',message:`Getting the ${component} ready…`,version:release.version,percent});
    });
    options.signal.throwIfAborted();
    const target=path.join(options.directory,`version-${release.version}-${randomUUID()}`);await rename(payload,target);
    return {executable:path.join(target,'docfoo.exe'),version:release.version,...(typeof archiveSha256==='string'?{archiveSha256}:{})};
  } finally { await rm(stage,{recursive:true,force:true}); }
}
