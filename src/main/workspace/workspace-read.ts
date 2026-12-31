import { constants, type Stats } from 'node:fs';
import { open, lstat, type FileHandle } from 'node:fs/promises';
import { StringDecoder } from 'node:string_decoder';
import { DEFAULT_MAX_BYTES, DEFAULT_MAX_LINES, formatSize, truncateHead } from '@earendil-works/pi-coding-agent';

export const FILE_READ_CHUNK_BYTES=32*1024;
export const EDIT_FILE_MAX_BYTES=200_000;
interface ReadOptions { signal?:AbortSignal; validate?:()=>void; }
export interface FileLine { number:number; prefix:string; bytes:number; }
const unchanged=(a:Stats,b:Stats)=>b.isFile()&&a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs;
const regular=(stat:Stats)=>{if(!stat.isFile()||!Number.isSafeInteger(stat.size)||stat.size<0)throw new Error('Choose a regular file.');};

export async function withReadFile<T>(file:string,options:ReadOptions,read:(handle:FileHandle,stat:Stats)=>Promise<T>):Promise<T> {
  options.signal?.throwIfAborted();options.validate?.();
  const before=await lstat(file);regular(before);
  const handle=await open(file,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));
  try{
    const initial=await handle.stat();regular(initial);
    if(!unchanged(before,initial))throw new Error('File changed before reading; read it again.');
    options.validate?.();options.signal?.throwIfAborted();
    const result=await read(handle,initial);
    options.signal?.throwIfAborted();options.validate?.();
    if(!unchanged(initial,await handle.stat())||!unchanged(initial,await lstat(file)))throw new Error('File changed while reading; read it again.');
    options.validate?.();return result;
  }finally{await handle.close();}
}

export function readBoundedFile(file:string,maxBytes:number,options:ReadOptions={}):Promise<Buffer> {
  if(!Number.isSafeInteger(maxBytes)||maxBytes<1)throw new Error('Invalid file byte limit.');
  return withReadFile(file,options,async(handle,stat)=>{
    if(stat.size>maxBytes)throw new Error(`File is too large (${formatSize(maxBytes)} maximum).`);
    const buffer=Buffer.alloc(Math.min(stat.size+1,maxBytes+1));let used=0;
    while(used<buffer.length){
      options.signal?.throwIfAborted();
      const {bytesRead}=await handle.read(buffer,used,buffer.length-used,used);if(!bytesRead)break;used+=bytesRead;
    }
    if(used>maxBytes||used!==stat.size)throw new Error('File grew or changed while reading; read it again.');
    return buffer.subarray(0,used);
  });
}
export async function readEditText(file:string,options:ReadOptions={}):Promise<string> {
  const buffer=await readBoundedFile(file,EDIT_FILE_MAX_BYTES,options);
  if(buffer.includes(0))throw new Error('File is not UTF-8 text.');
  return buffer.toString('utf8');
}

function utf8Head(value:string,maxBytes:number):string {
  const bytes=Buffer.from(value);if(bytes.length<=maxBytes)return value;
  let end=maxBytes;while(end>0&&(bytes[end]!&0xc0)===0x80)end--;
  return bytes.subarray(0,end).toString('utf8');
}

export async function scanTextFile(file:string,visit:(line:FileLine)=>boolean|void,options:ReadOptions&{prefixBytes?:number}={}):Promise<number> {
  return withReadFile(file,options,async(handle,stat)=>{
    const buffer=Buffer.alloc(FILE_READ_CHUNK_BYTES),decoder=new StringDecoder('utf8'),prefixLimit=options.prefixBytes??DEFAULT_MAX_BYTES+1;
    let position=0,number=1,prefix='',bytes=0,prefixBytes=0,stopped=false;
    const append=(part:string)=>{
      bytes+=Buffer.byteLength(part);
      if(prefixBytes<prefixLimit){const head=utf8Head(part,prefixLimit-prefixBytes);prefix+=head;prefixBytes+=Buffer.byteLength(head);}
    };
    const consume=(chunk:string)=>{
      let start=0;
      while(!stopped){const end=chunk.indexOf('\n',start);if(end<0){append(chunk.slice(start));break;}
        append(chunk.slice(start,end));stopped=visit({number,prefix,bytes})===false;
        number++;prefix='';bytes=0;prefixBytes=0;start=end+1;
      }
    };
    while(position<stat.size&&!stopped){
      options.signal?.throwIfAborted();
      const {bytesRead}=await handle.read(buffer,0,Math.min(buffer.length,stat.size-position),position);
      if(!bytesRead)throw new Error('File changed while reading; read it again.');
      const chunk=buffer.subarray(0,bytesRead);if(chunk.includes(0))throw new Error('File is not UTF-8 text.');
      consume(decoder.write(chunk));position+=bytesRead;
      if(position%(1024*1024)<FILE_READ_CHUNK_BYTES)options.validate?.();
    }
    if(!stopped){consume(decoder.end());visit({number,prefix,bytes});}
    return number;
  });
}

export async function readTextPage(file:string,input:{offset?:number;limit?:number},options:ReadOptions={}) {
  const start=input.offset??1,limit=input.limit;
  if(!Number.isSafeInteger(start)||start<1||limit!==undefined&&(!Number.isSafeInteger(limit)||limit<1))throw new Error('offset and limit must be positive integer line counts.');
  let captured='',capturedBytes=0,selectedLines=0,selectedBytes=0,lastEmpty=false,firstLineBytes=0,complete=true;
  const totalLines=await scanTextFile(file,line=>{
    if(line.number<start||limit!==undefined&&line.number>=start+limit)return;
    const separator=selectedLines?'\n':'';selectedLines++;selectedBytes+=line.bytes+(separator?1:0);lastEmpty=line.bytes===0;
    if(selectedLines===1)firstLineBytes=line.bytes;
    if(selectedLines>DEFAULT_MAX_LINES+1||capturedBytes>=DEFAULT_MAX_BYTES+1){complete=false;return;}
    const available=DEFAULT_MAX_BYTES+1-capturedBytes,part=utf8Head(separator+line.prefix,available);
    captured+=part;capturedBytes+=Buffer.byteLength(part);
    if(Buffer.byteLength(part)<line.bytes+(separator?1:0))complete=false;
  },options);
  if(start>totalLines)throw new Error(`Offset ${start} is beyond end of file (${totalLines} lines total)`);
  const candidate=!complete&&capturedBytes<=DEFAULT_MAX_BYTES?captured+'x'.repeat(DEFAULT_MAX_BYTES-capturedBytes+1):captured;
  const truncation=truncateHead(candidate);
  truncation.totalLines=selectedLines-(lastEmpty?1:0);truncation.totalBytes=selectedBytes;
  let output=truncation.content;
  if(firstLineBytes>DEFAULT_MAX_BYTES){
    output=`[Line ${start} is ${formatSize(firstLineBytes)}, exceeds ${formatSize(DEFAULT_MAX_BYTES)} limit. Narrow the search or use an explicitly approved shell command to inspect part of this line.]`;
  }else if(truncation.truncated){
    const end=start+truncation.outputLines-1;
    output+=`\n\n[Showing lines ${start}-${end} of ${totalLines}${truncation.truncatedBy==='bytes'?` (${formatSize(DEFAULT_MAX_BYTES)} limit)`:''}. Use offset=${end+1} to continue.]`;
  }else if(limit!==undefined&&start+selectedLines-1<totalLines){
    output+=`\n\n[${totalLines-(start+selectedLines-1)} more lines in file. Use offset=${start+selectedLines} to continue.]`;
  }
  return {content:[{type:'text' as const,text:output}],details:{totalLines,...(truncation.truncated?{truncation}:{})}};
}
