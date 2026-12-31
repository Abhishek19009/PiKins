import { parentPort } from 'node:worker_threads';
import { convertToPng,resizeImage } from '@earendil-works/pi-coding-agent';
parentPort!.once('message',async(input:{bytes:Uint8Array;width:number;height:number;preview:boolean})=>{
  try {
    const result=input.preview&&(input.width>1||input.height>1)
      ?await resizeImage(input.bytes,'image/webp',{maxWidth:Math.max(1,Math.min(560,input.width-1)),maxHeight:Math.max(1,Math.min(560,input.height-1)),maxBytes:2_000_000})
      :await convertToPng(Buffer.from(input.bytes).toString('base64'),'image/webp');
    if(!result||!['image/png','image/jpeg'].includes(result.mimeType))throw new Error('Could not decode this WebP image.');
    parentPort!.postMessage({data:result.data});
  }catch(error){parentPort!.postMessage({error:error instanceof Error?error.message:'Image conversion failed.'});}
});
