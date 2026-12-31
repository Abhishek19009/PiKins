import { createReadToolDefinition } from '@earendil-works/pi-coding-agent';
import { withReadFile, readBoundedFile } from './workspace-read.js';
import { imageFormat } from '../media/media-format.js';
import { IMAGE_MAX_BYTES, IMAGE_MAX_PIXELS } from '../../shared/media/media.js';

export async function workspaceImageMime(file:string,options:{signal?:AbortSignal;validate:()=>void}):Promise<string|undefined> {
  return withReadFile(file,options,async handle=>{
    const header=Buffer.alloc(32),{bytesRead}=await handle.read(header,0,header.length,0),buf=header.subarray(0,bytesRead);
    if(buf.length>=8&&buf.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return 'image/png';
    if(buf.length>=3&&buf[0]===255&&buf[1]===216&&buf[2]===255)return 'image/jpeg';
    if(buf.length>=12&&buf.toString('ascii',0,4)==='RIFF'&&buf.toString('ascii',8,12)==='WEBP')return 'image/webp';
    if(buf.length>=10&&/^GIF8[79]a$/.test(buf.toString('ascii',0,6)))return 'image/gif';
    if(buf.length>=26&&buf.toString('ascii',0,2)==='BM')return 'image/bmp';
    return undefined;
  });
}
function validateImage(buffer:Buffer,mime:string):void {
  if(mime!=='image/gif'&&mime!=='image/bmp'){imageFormat(buffer);return;}
  const core=mime==='image/bmp'&&buffer.readUInt32LE(14)===12;
  const width=mime==='image/gif'?buffer.readUInt16LE(6):core?buffer.readUInt16LE(18):buffer.readInt32LE(18);
  const height=mime==='image/gif'?buffer.readUInt16LE(8):core?buffer.readUInt16LE(20):Math.abs(buffer.readInt32LE(22));
  if(width<=0||height<=0||width>16000||height>16000||width*height>IMAGE_MAX_PIXELS)throw new Error('Image dimensions are too large or invalid. Resize it first.');
}
export function workspaceImageReader(root:string,file:string,mime:string,validate:()=>void,signal?:AbortSignal) {
  return createReadToolDefinition(root,{operations:{
    access:async()=>{signal?.throwIfAborted();validate();},
    detectImageMimeType:async()=>mime,
    readFile:async()=>{const buffer=await readBoundedFile(file,IMAGE_MAX_BYTES,{signal,validate});validateImage(buffer,mime);return buffer;},
  }});
}
