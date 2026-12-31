import { lookup } from 'node:dns/promises';
import { isIP,BlockList } from 'node:net';
const specialV6=new BlockList();
for(const [network,prefix] of [['2001::',23],['2001:db8::',32],['2002::',16],['3ffe::',16],['3fff::',20]] as const)specialV6.addSubnet(network,prefix,'ipv6');
import http from 'node:http';
import https from 'node:https';
import { IMAGE_MAX_BYTES } from '../../shared/media/media.js';
export function publicAddress(address:string):boolean {
  if(isIP(address)===4){const [a=0,b=0,c=0]=address.split('.').map(Number);return a>0&&a<224&&a!==10&&a!==127&&!(a===169&&b===254)&&!(a===172&&b>=16&&b<=31)&&!(a===192&&(b===168||b===0||b===2))&&!(a===100&&b>=64&&b<=127)&&!(a===198&&(b===18||b===19||b===51&&c===100))&&!(a===203&&b===0&&c===113);}
  return isIP(address)===6&&/^[23][0-9a-f]{3}:/i.test(address)&&!specialV6.check(address,'ipv6');
}
export function publicImageUrl(raw:string):URL {
  if(raw.length>4000)throw new Error('Image URL is too long.');const url=new URL(raw);
  if(!['https:','http:'].includes(url.protocol)||url.username||url.password||url.port&& !['80','443'].includes(url.port))throw new Error('Use a public http(s) image URL without credentials.');
  if(['localhost','localhost.localdomain'].includes(url.hostname.toLowerCase()))throw new Error('Private network images are not allowed.');return url;
}
export async function fetchPublicImage(raw:string,signal?:AbortSignal,redirects=0):Promise<Buffer> {
  signal=signal?AbortSignal.any([signal,AbortSignal.timeout(15000)]):AbortSignal.timeout(15000);
  const url=publicImageUrl(raw),host=url.hostname.replace(/^\[|\]$/g,'');
  const addresses=await new Promise<Array<{address:string;family:number}>>((resolve,reject)=>{const abort=()=>reject(new Error('Image download cancelled or timed out.'));signal!.addEventListener('abort',abort,{once:true});if(signal!.aborted)abort();void lookup(host,{all:true}).then(resolve,reject).finally(()=>signal!.removeEventListener('abort',abort));});if(!addresses.length||addresses.some(a=>!publicAddress(a.address)))throw new Error('Private or reserved network images are not allowed.');
  if(signal?.aborted)throw new Error('Image sharing cancelled.');
  const address=addresses[0]!;
  return new Promise<Buffer>((resolve,reject)=>{
    const request=(url.protocol==='https:'?https:http).get(url,{headers:{Accept:'image/png,image/jpeg,image/webp','User-Agent':'PiKins'},agent:false,signal,lookup:((_host:unknown,opts:{all?:boolean},done:Function)=>opts.all?done(null,[address]):done(null,address.address,address.family)) as never},response=>{
      if([301,302,303,307,308].includes(response.statusCode??0)&&response.headers.location){response.resume();if(redirects>=3){reject(new Error('Too many image redirects.'));return;}void fetchPublicImage(new URL(response.headers.location,url).href,signal,redirects+1).then(resolve,reject);return;}
      if(response.statusCode!==200){response.resume();reject(new Error(`Could not download image (HTTP ${response.statusCode}).`));return;}
      if(Number(response.headers['content-length'])>IMAGE_MAX_BYTES){response.destroy();reject(new Error('Images must be at most 10 MB.'));return;}
      const chunks:Buffer[]=[];let size=0;response.on('data',(chunk:Buffer)=>{size+=chunk.length;if(size>IMAGE_MAX_BYTES){response.destroy(new Error('Images must be at most 10 MB.'));return;}chunks.push(chunk);});response.on('error',reject);response.on('end',()=>resolve(Buffer.concat(chunks)));
    });request.setTimeout(15000,()=>request.destroy(new Error('Image download timed out.')));request.on('error',reject);
  });
}
