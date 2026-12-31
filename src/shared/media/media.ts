export const IMAGE_MAX_BYTES = 10_000_000;
export const IMAGE_MAX_COUNT = 8;
export const IMAGE_MAX_PIXELS = 40_000_000;
export const IMAGE_MIMES = ['image/png','image/jpeg','image/webp'] as const;
export interface ChatImage {
  id:string; name:string; mimeType:string; width:number; height:number; bytes:number;
  source?:string; capturedAt?:number;
}
export function validImageRef(input:unknown):input is ChatImage {
  if(!input||typeof input!=='object')return false;
  const v=input as ChatImage;
  return /^[a-f0-9]{64}$/.test(v.id)&&typeof v.name==='string'&&v.name.length<=150&&(IMAGE_MIMES as readonly string[]).includes(v.mimeType)&&Number.isSafeInteger(v.width)&&v.width>0&&Number.isSafeInteger(v.height)&&v.height>0&&v.width*v.height<=IMAGE_MAX_PIXELS&&Number.isSafeInteger(v.bytes)&&v.bytes>0&&v.bytes<=IMAGE_MAX_BYTES;
}
