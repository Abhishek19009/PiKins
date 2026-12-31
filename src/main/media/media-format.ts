import { IMAGE_MAX_BYTES, IMAGE_MAX_PIXELS } from '../../shared/media/media.js';
export function imageFormat(buf:Buffer):{mimeType:string;width:number;height:number} {
  if(!buf.length||buf.length>IMAGE_MAX_BYTES)throw new Error('Images must be at most 10 MB.');
  let mimeType='',width=0,height=0;
  if(buf.length>=24&&buf.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))&&buf.toString('ascii',12,16)==='IHDR'){
    mimeType='image/png';width=buf.readUInt32BE(16);height=buf.readUInt32BE(20);
  }else if(buf.length>=12&&buf[0]===255&&buf[1]===216){
    mimeType='image/jpeg';let at=2;
    while(at+3<buf.length){if(buf[at++]!==255)break;while(buf[at]===255)at++;const marker=buf[at++]!;if(marker===217||marker===218)break;if(marker===1||marker>=208&&marker<=215)continue;const size=buf.readUInt16BE(at);if(size<2||at+size>buf.length)break;
      if([192,193,194,195,197,198,199,201,202,203,205,206,207].includes(marker)&&size>=7){height=buf.readUInt16BE(at+3);width=buf.readUInt16BE(at+5);break;}at+=size;
    }
  }else if(buf.length>=25&&buf.toString('ascii',0,4)==='RIFF'&&buf.toString('ascii',8,12)==='WEBP'){
    mimeType='image/webp';const kind=buf.toString('ascii',12,16);
    if(kind==='VP8X'&&buf.length>=30){width=buf.readUIntLE(24,3)+1;height=buf.readUIntLE(27,3)+1;}
    else if(kind==='VP8 '&&buf.length>=30&&buf[23]===157&&buf[24]===1&&buf[25]===42){width=buf.readUInt16LE(26)&16383;height=buf.readUInt16LE(28)&16383;}
    else if(kind==='VP8L'&&buf[20]===47){const bits=buf.readUInt32LE(21);width=(bits&16383)+1;height=((bits>>>14)&16383)+1;}
  }
  if(!mimeType||!width||!height)throw new Error('Choose a valid PNG, JPEG, or WebP image. SVG and other formats are not supported.');
  if(width>16000||height>16000||width*height>IMAGE_MAX_PIXELS)throw new Error('Image dimensions are too large (40 megapixels maximum). Resize it first.');
  return {mimeType,width,height};
}
