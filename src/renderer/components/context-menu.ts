export interface MenuItem { label?:string; icon?:'pin'|'folder'|'new'|'rename'|'up'|'down'|'trash'; danger?:boolean; disabled?:boolean; checked?:boolean; separator?:boolean; action?:()=>void; children?:()=>MenuItem[]; }
const paths={pin:'M9 3h6l-1 6 4 3v2H6v-2l4-3ZM12 14v7',folder:'M3 6h7l2 2h9v12H3Z',new:'M3 6h7l2 2h9v12H3ZM12 11v6m-3-3h6',rename:'m15 5 4 4M4 20l4-1L20 7l-4-4L4 15Z',up:'m6 14 6-6 6 6',down:'m6 10 6 6 6-6',trash:'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7'};
interface Panel {element:HTMLElement; parent?:HTMLButtonElement;}

export class ContextMenu {
  private panels:Panel[]=[];
  private source?:HTMLElement;
  get isOpen():boolean {return this.panels.length>0;}
  constructor(private changed:()=>void=()=>{}){}
  open(source:HTMLElement,event:MouseEvent|KeyboardEvent,items:MenuItem[]):void {
    event.preventDefault();event.stopPropagation();this.close(false);this.source=source;
    const panel=this.build(items,0);this.panels.push({element:panel});document.body.append(panel);
    const rect=source.getBoundingClientRect(),mouse=event instanceof MouseEvent&&(event.clientX!==0||event.clientY!==0);
    this.position(panel,mouse?event.clientX:rect.left+8,mouse?event.clientY:rect.bottom+4);
    document.addEventListener('pointerdown',this.outside,true);document.addEventListener('keydown',this.key,true);document.addEventListener('scroll',this.scroll,true);window.addEventListener('resize',this.resize);
    this.buttons(panel)[0]?.focus({preventScroll:true});this.changed();
  }
  private build(items:MenuItem[],depth:number):HTMLElement {
    const menu=document.createElement('div');menu.className='context-menu';menu.setAttribute('role','menu');menu.setAttribute('aria-label',depth?'Move bot to collection':'Sidebar options');
    for(const item of items){
      if(item.separator){const line=document.createElement('div');line.className='context-menu-separator';line.setAttribute('role','separator');menu.append(line);continue;}
      const button=document.createElement('button');button.type='button';button.className=item.danger?'context-menu-item context-menu-danger':'context-menu-item';button.disabled=!!item.disabled;button.setAttribute('role',item.checked===undefined?'menuitem':'menuitemradio');
      if(item.checked!==undefined)button.setAttribute('aria-checked',String(item.checked));
      const icon=document.createElement('span');icon.className='context-menu-icon';icon.setAttribute('aria-hidden','true');
      if(item.checked)icon.textContent='✓';else if(item.icon)icon.innerHTML=`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[item.icon]}"/></svg>`;
      const label=document.createElement('span');label.className='context-menu-label';label.textContent=item.label??'';button.title=item.label??'';button.append(icon,label);
      if(item.children){button.setAttribute('aria-haspopup','menu');button.setAttribute('aria-expanded','false');const arrow=document.createElement('span');arrow.className='context-menu-arrow';arrow.textContent='›';arrow.setAttribute('aria-hidden','true');button.append(arrow);}
      const children=(focus=false)=>{if(!item.children)return;this.removeAfter(depth);const child=this.build(item.children(),depth+1);this.panels.push({element:child,parent:button});button.setAttribute('aria-expanded','true');document.body.append(child);const rect=button.getBoundingClientRect();this.position(child,rect.right+4,rect.top,rect.left);if(focus)this.buttons(child)[0]?.focus({preventScroll:true});};
      button.onpointerenter=()=>item.children?children():this.removeAfter(depth);
      button.onclick=()=>{if(item.children)children(true);else{this.close(true);item.action?.();}};
      button.onkeydown=event=>{if(event.key==='ArrowRight'&&item.children){event.preventDefault();event.stopPropagation();children(true);}};
      menu.append(button);
    }
    return menu;
  }
  private buttons(panel:HTMLElement):HTMLButtonElement[]{return [...panel.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];}
  private position(panel:HTMLElement,x:number,y:number,parentLeft?:number):void {
    const width=panel.offsetWidth,height=panel.offsetHeight;
    if(parentLeft!==undefined&&x+width>window.innerWidth-10)x=parentLeft-width-4;
    panel.style.left=`${Math.max(10,Math.min(x,window.innerWidth-width-10))}px`;panel.style.top=`${Math.max(10,Math.min(y,window.innerHeight-height-10))}px`;
  }
  private removeAfter(depth:number):void {for(const panel of this.panels.splice(depth+1)){panel.parent?.setAttribute('aria-expanded','false');panel.element.remove();}}
  private readonly outside=(event:PointerEvent)=>{const target=event.target;if(target instanceof Node&&!this.panels.some(panel=>panel.element.contains(target)))this.close(false);};
  private readonly scroll=(event:Event)=>{const target=event.target;if(target instanceof Node&&this.panels.some(panel=>panel.element.contains(target)))return;this.close(false);};
  private readonly resize=()=>this.close(false);
  private readonly key=(event:KeyboardEvent)=>{
    if(!this.isOpen)return;
    const depth=this.panels.findIndex(panel=>panel.element.contains(document.activeElement)),panel=this.panels[Math.max(0,depth)];if(!panel)return;
    const buttons=this.buttons(panel.element),index=buttons.indexOf(document.activeElement as HTMLButtonElement);
    if(['ArrowDown','ArrowUp','Home','End'].includes(event.key)){event.preventDefault();event.stopImmediatePropagation();const next=event.key==='Home'?0:event.key==='End'?buttons.length-1:(index+(event.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length;buttons[next]?.focus({preventScroll:true});}
    else if(event.key==='ArrowLeft'&&depth>0){event.preventDefault();event.stopImmediatePropagation();const parent=panel.parent;this.removeAfter(depth-1);parent?.focus({preventScroll:true});}
    else if(event.key==='Escape'||event.key==='Tab'){event.preventDefault();event.stopImmediatePropagation();this.close(true);}
  };
  close(restore=false):void {
    const open=this.isOpen;for(const panel of this.panels){panel.parent?.setAttribute('aria-expanded','false');panel.element.remove();}this.panels=[];
    document.removeEventListener('pointerdown',this.outside,true);document.removeEventListener('keydown',this.key,true);document.removeEventListener('scroll',this.scroll,true);window.removeEventListener('resize',this.resize);
    if(restore&&this.source?.isConnected)this.source.focus({preventScroll:true});this.source=undefined;if(open)this.changed();
  }
}
