import type { ChatImage } from '../../shared/media/media.js';
type Send=(name:string,payload?:unknown)=>Promise<unknown>;
type Open=(title:string,create:(body:HTMLElement)=>void,className?:string)=>void;
const element=(tag:string,cls='',text='')=>{const node=document.createElement(tag);node.className=cls;node.textContent=text;return node;};
export class ChatImages {
  constructor(private send:Send,private open:Open,private notify:(text:string)=>void){}
  gallery(images:readonly ChatImage[],botId:string):{element:HTMLElement;dispose:()=>void} {
    const root=element('div','chat-gallery');root.dataset.count=String(images.length);root.setAttribute('aria-label',`${images.length} shared image${images.length===1?'':'s'}`);
    const observer=new IntersectionObserver(entries=>{for(const entry of entries)if(entry.isIntersecting){observer.unobserve(entry.target);const img=entry.target as HTMLImageElement,index=Number(img.dataset.index),image=images[index]!;void this.send('media:read',{botId,id:image.id,preview:true}).then(value=>{if(!img.isConnected)return;const data=value as {data:string;mimeType:string};img.src=`data:${data.mimeType};base64,${data.data}`;}).catch(()=>{if(img.isConnected)img.alt='Image preview unavailable';});}});
    images.slice(0,4).forEach((image,index)=>{
      const tile=element('button','image-tile') as HTMLButtonElement;tile.type='button';tile.title=image.name;tile.setAttribute('aria-label',`View ${image.name}`);
      const img=document.createElement('img');img.alt=image.name;img.decoding='async';img.dataset.index=String(index);img.style.aspectRatio=String(image.width/image.height);tile.append(img);observer.observe(img);
      if(index===3&&images.length>4)tile.append(element('span','gallery-more',`+${images.length-3}`));tile.onclick=()=>this.view(images,index,botId);root.append(tile);
    });
    const shot=images.find(image=>image.capturedAt);if(shot){let source='Browser screenshot';try{source=new URL(shot.source!).hostname;}catch{}root.append(element('small','image-caption',`${source} · ${new Date(shot.capturedAt!).toLocaleString([], {dateStyle:'medium',timeStyle:'short'})}`));}
    return {element:root,dispose:()=>observer.disconnect()};
  }
  view(images:readonly ChatImage[],initial:number,botId:string):void {
    this.open('Image preview',body=>{
      const controls=element('div','image-viewer-controls'),previous=element('button','secondary','Previous') as HTMLButtonElement,next=element('button','secondary','Next') as HTMLButtonElement,zoom=element('button','secondary','100%') as HTMLButtonElement,fit=element('button','secondary','Fit') as HTMLButtonElement,save=element('button','primary','Save image') as HTMLButtonElement,copy=element('button','secondary','Copy image') as HTMLButtonElement;
      const zoomOut=element('button','secondary','−') as HTMLButtonElement,zoomIn=element('button','secondary','+') as HTMLButtonElement;zoomOut.setAttribute('aria-label','Zoom out');zoomIn.setAttribute('aria-label','Zoom in');
      const stage=element('div','image-viewer-stage'),img=document.createElement('img'),caption=element('p','image-viewer-caption');stage.tabIndex=0;stage.setAttribute('aria-label','Image view; use left and right arrows to navigate');stage.append(img);body.append(controls,stage,caption);controls.append(previous,next,fit,zoomOut,zoom,zoomIn,save,copy);
      let index=initial,request=0,scale=1;const load=async()=>{const image=images[index]!,stamp=++request;previous.disabled=index===0;next.disabled=index===images.length-1;img.removeAttribute('src');img.alt=image.name;img.classList.remove('actual-size');img.style.width='';img.style.height='';scale=1;zoom.textContent='100%';stage.scrollTo(0,0);caption.textContent=`${image.name} · ${image.width} × ${image.height} · ${index+1} / ${images.length}`;
        try{const data=await this.send('media:read',{botId,id:image.id}) as {data:string;mimeType:string};if(body.isConnected&&request===stamp)img.src=`data:${data.mimeType};base64,${data.data}`;}catch(e){if(body.isConnected&&request===stamp)caption.textContent=e instanceof Error?e.message:'Image unavailable';}};
      previous.onclick=()=>{if(index>0){index--;void load();}};next.onclick=()=>{if(index<images.length-1){index++;void load();}};fit.onclick=()=>{img.classList.remove('actual-size');img.style.width='';img.style.height='';zoom.textContent='100%';};
      const setScale=(value:number)=>{scale=Math.max(.1,Math.min(4,value));img.classList.add('actual-size');img.style.width=`${Math.round(images[index]!.width*scale)}px`;img.style.height=`${Math.round(images[index]!.height*scale)}px`;zoom.textContent=`${Math.round(scale*100)}%`;};
      const currentScale=()=>img.classList.contains('actual-size')?scale:Math.min(1,(stage.clientWidth-20)/images[index]!.width,(stage.clientHeight-20)/images[index]!.height);zoom.onclick=()=>setScale(1);zoomIn.onclick=()=>setScale(currentScale()*1.5);zoomOut.onclick=()=>setScale(currentScale()/1.5);
      stage.onkeydown=e=>{if(e.key==='ArrowLeft'){e.preventDefault();previous.click();}else if(e.key==='ArrowRight'){e.preventDefault();next.click();}};
      const action=async(name:string,button:HTMLButtonElement)=>{button.disabled=true;try{const result=await this.send(name,{botId,id:images[index]!.id});if(result===true)this.notify(name==='media:copy'?'Image copied.':'Image saved.');}catch(e){this.notify(e instanceof Error?e.message:String(e));}finally{button.disabled=false;}};
      save.onclick=()=>void action('media:save',save);copy.onclick=()=>void action('media:copy',copy);void load();setTimeout(()=>{if(stage.isConnected)stage.focus();},0);
    },'image-viewer');
  }
}
export function imageFiles(data:DataTransfer|null):File[]{return data?[...data.files].filter(file=>['image/png','image/jpeg','image/webp'].includes(file.type)||/\.(png|jpe?g|webp)$/i.test(file.name)):[];}
export async function imageFilePayload(files:readonly File[]):Promise<Array<{name:string;data:string}>> {
  if(files.length>8)throw new Error('Attach at most 8 images.');return Promise.all(files.map(async file=>{if(file.size>10_000_000)throw new Error('Images must be at most 10 MB.');const bytes=new Uint8Array(await file.arrayBuffer());let binary='';for(let at=0;at<bytes.length;at+=32768)binary+=String.fromCharCode(...bytes.subarray(at,at+32768));return {name:file.name||'Pasted image.png',data:btoa(binary)};}));
}
