import { getProviderLogoMetadata, providerLogo } from './provider-logos.js';
import { PROVIDER_ID, PROVIDER_NAME } from '../../../pikins-model/identity.mjs';

export interface SelectableModel { key:string; name:string; provider?:string; overridden?:boolean; }
export function overrideIcon():HTMLElement {
  const icon=node('span','model-override-badge');icon.title='Custom overrides applied';icon.setAttribute('role','img');icon.setAttribute('aria-label',icon.title);
  icon.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M4 7h5m4 0h7M4 17h9m4 0h3"/><circle cx="11" cy="7" r="2"/><circle cx="15" cy="17" r="2"/></svg>';return icon;
}
interface Model extends SelectableModel { provider:string; }
interface ExistingPicker { picker:HTMLDetailsElement; label:HTMLElement; list:HTMLElement; }
const node=<K extends keyof HTMLElementTagNameMap>(tag:K,cls='',text='')=>{const item=document.createElement(tag);item.className=cls;item.textContent=text;return item;};
const providerName=(id:string)=>{if(id===PROVIDER_ID)return PROVIDER_NAME;const name=getProviderLogoMetadata(id)?.brandName;return !name?id:name.toLowerCase().replace(/[^a-z0-9]/g,'')===id.toLowerCase().replace(/[^a-z0-9]/g,'')?name:`${name} · ${id}`;};
const labelFor=(model:Model)=>`${model.name} · ${model.provider===PROVIDER_ID?PROVIDER_NAME:model.provider}`;

export class ModelSelect {
  private static active?:ModelSelect;
  private static instances=new Set<WeakRef<ModelSelect>>();
  private static refreshButtons=new Set<WeakRef<HTMLButtonElement>>();
  private static refreshing?:Promise<void>;
  static onRefresh:()=>Promise<void>=async()=>{};
  static catalogueChanged():void {for(const reference of this.instances){const picker=reference.deref();if(!picker?.select.isConnected)this.instances.delete(reference);else picker.reload?.();}}
  static refreshButton(text=''):HTMLButtonElement {
    const button=node('button',text?'secondary model-refresh':'icon model-refresh');button.type='button';button.title='Refresh model catalogue';button.setAttribute('aria-label',button.title);
    button.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 7v5h-5M4 17v-5h5M6.1 7a7 7 0 0 1 11.6-1L20 9M4 15l2.3 3A7 7 0 0 0 17.9 17"/></svg>';if(text)button.append(node('span','',text));
    button.disabled=!!this.refreshing;this.refreshButtons.add(new WeakRef(button));button.onpointerdown=event=>event.preventDefault();
    button.onclick=()=>{if(this.refreshing)return;const update=(busy:boolean)=>{for(const reference of this.refreshButtons){const item=reference.deref();if(!item?.isConnected)this.refreshButtons.delete(reference);else{item.disabled=busy;item.setAttribute('aria-busy',String(busy));}}};
      this.refreshing=Promise.resolve().then(()=>this.onRefresh()).finally(()=>{this.refreshing=undefined;update(false);});update(true);void this.refreshing.catch(()=>{});
    };return button;
  }
  reload?:()=>void;
  static onVisibilityChange:()=>void=()=>{};
  static get isOpen():boolean {return !!this.active;}
  static containsPopup(target:Node):boolean {return !!this.active?.popup.contains(target);}
  static closeOpen():void {this.active?.close(false);}
  readonly element:HTMLDetailsElement;
  private readonly summary:HTMLElement;
  private readonly label:HTMLElement;
  private readonly list:HTMLElement;
  private readonly badge=overrideIcon();
  private statusKey?:string;
  private readonly popup=node('div','model-popup');
  private readonly search=node('input','input model-search');
  private models:Model[]=[];
  private blankLabel='Choose a model…';
  private allowBlank=false;
  private signature='';
  private buttons:HTMLButtonElement[]=[];
  private index=-1;
  private readonly observer=new MutationObserver(()=>{if(!this.summary.isConnected||!this.summary.getClientRects().length)this.close(false);});
  constructor(readonly select:HTMLSelectElement,title:string,existing?:ExistingPicker){
    this.element=existing?.picker??node('details','model-picker');
    this.label=existing?.label??node('span');
    this.summary=this.element.querySelector('summary')??node('summary','input model-trigger');
    if(!existing){this.label.id=`${select.id}-value`;this.summary.append(this.label);this.element.append(this.summary);}
    this.summary.append(this.badge);ModelSelect.instances.add(new WeakRef(this));
    this.summary.setAttribute('aria-label',title);this.summary.setAttribute('aria-haspopup','dialog');this.summary.setAttribute('aria-expanded','false');
    this.list=existing?.list??node('div','model-choices');this.list.remove();this.list.id||=`${select.id}-choices`;this.list.setAttribute('role','listbox');this.list.setAttribute('aria-label',`Available ${title.toLowerCase()}`);
    this.popup.id=`${select.id}-popup`;this.popup.setAttribute('role','dialog');this.popup.setAttribute('aria-label',`Choose ${title.toLowerCase()}`);this.summary.setAttribute('aria-controls',this.popup.id);
    this.search.type='search';this.search.placeholder='Search models or providers…';this.search.setAttribute('aria-label',`Search ${title.toLowerCase()}`);this.search.setAttribute('role','combobox');this.search.setAttribute('aria-autocomplete','list');this.search.setAttribute('aria-controls',this.list.id);
    const toolbar=node('div','model-search-bar');toolbar.append(this.search,ModelSelect.refreshButton());this.popup.append(toolbar,this.list);
    select.classList.add('hidden');select.setAttribute('aria-hidden','true');select.tabIndex=-1;
    this.summary.onclick=event=>{if(select.disabled){event.preventDefault();return;}event.preventDefault();this.element.open?this.close(true):this.open();};
    this.summary.onkeydown=event=>{if(['ArrowDown','ArrowUp'].includes(event.key)&&!select.disabled){event.preventDefault();this.open();}};
    this.element.ontoggle=()=>{if(this.element.open&&ModelSelect.active!==this)this.open();else if(!this.element.open&&ModelSelect.active===this)this.close(false);};
    this.search.oninput=()=>{this.renderChoices();this.position();};
    this.search.onkeydown=event=>{
      if(event.isComposing)return;
      if(event.key==='ArrowDown'||event.key==='ArrowUp'){event.preventDefault();event.stopPropagation();if(this.buttons.length){this.index=(this.index+(event.key==='ArrowDown'?1:-1)+this.buttons.length)%this.buttons.length;this.highlight();}}
      else if(event.key==='Enter'){event.preventDefault();event.stopPropagation();this.buttons[this.index]?.click();}
    };
    this.list.onkeydown=event=>{
      if(event.key==='ArrowDown'||event.key==='ArrowUp'){event.preventDefault();if(this.buttons.length){this.index=(this.buttons.indexOf(document.activeElement as HTMLButtonElement)+(event.key==='ArrowDown'?1:-1)+this.buttons.length)%this.buttons.length;this.buttons[this.index]!.focus();this.highlight();}}
    };
    select.addEventListener('change',()=>this.sync());
    this.sync();
  }
  setModels(models:readonly SelectableModel[],blankLabel:string,allowBlank=false):void {
    const signature=JSON.stringify([models,blankLabel,allowBlank]);if(signature===this.signature){this.sync();return;}this.signature=signature;
    this.blankLabel=blankLabel;this.allowBlank=allowBlank;
    const seen=new Set<string>();this.models=models.flatMap(item=>{
      if(seen.has(item.key))return [];seen.add(item.key);const provider=item.provider||item.key.split('/')[0]||'Other',suffix=` · ${provider}`;
      return [{...item,provider,name:item.name.endsWith(suffix)?item.name.slice(0,-suffix.length):item.name}];
    }).sort((a,b)=>providerName(a.provider).localeCompare(providerName(b.provider))||a.provider.localeCompare(b.provider)||a.name.localeCompare(b.name,undefined,{numeric:true})||a.key.localeCompare(b.key));
    const previous=this.select.value;this.select.replaceChildren(new Option(blankLabel,''));this.select.options[0]!.disabled=!allowBlank;
    let group:HTMLOptGroupElement|undefined,provider='';
    for(const model of this.models){if(provider!==model.provider){provider=model.provider;group=node('optgroup');group.label=providerName(provider);this.select.append(group);}group!.append(new Option(labelFor(model),model.key));}
    this.select.value=previous;this.sync();if(ModelSelect.active===this){this.renderChoices();this.position();}
  }
  setValue(value:string,display?:string,statusKey?:string):void {this.select.value=value;this.statusKey=statusKey;this.sync(display);}
  sync(display?:string):void {
    this.label.textContent=display??this.select.selectedOptions[0]?.text??this.blankLabel;
    const overridden=!!this.models.find(model=>model.key===(this.statusKey??this.select.value))?.overridden;this.badge.classList.toggle('hidden',!overridden);
    this.summary.title=`${this.label.textContent}${overridden?' · Custom overrides applied':''}`;this.summary.setAttribute('aria-disabled',String(this.select.disabled));this.element.classList.toggle('model-disabled',this.select.disabled);
    if(this.select.disabled)this.close(false);
    if(ModelSelect.active===this)for(const button of this.buttons){const selected=button.dataset.value===this.select.value;button.classList.toggle('selected',selected);button.setAttribute('aria-selected',String(selected));button.setAttribute('aria-pressed',String(selected));}
  }
  private open():void {
    if(this.select.disabled||!this.summary.isConnected)return;
    if(ModelSelect.active===this)return;
    ModelSelect.closeOpen();ModelSelect.active=this;this.element.open=true;this.search.value='';this.renderChoices();document.body.append(this.popup);
    this.summary.setAttribute('aria-expanded','true');this.search.setAttribute('aria-expanded','true');this.position();this.search.focus({preventScroll:true});this.highlight();
    document.addEventListener('pointerdown',this.outside,true);document.addEventListener('keydown',this.key,true);document.addEventListener('focusin',this.focusOutside);
    window.addEventListener('resize',this.position);document.addEventListener('scroll',this.position,true);
    this.observer.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['class','hidden']});ModelSelect.onVisibilityChange();
  }
  private renderChoices():void {
    const query=this.search.value.trim().toLocaleLowerCase(),words=query.split(/\s+/).filter(Boolean);
    const visible=this.models.filter(model=>{const text=`${model.name} ${model.provider} ${providerName(model.provider)} ${model.key}`.toLocaleLowerCase();return words.every(word=>text.includes(word));});
    this.list.replaceChildren();this.list.scrollTop=0;this.buttons=[];
    const add=(label:string,value:string)=>{
      const button=node('button','model-choice');button.append(node('span','model-choice-label',label));if(this.models.find(model=>model.key===value)?.overridden)button.append(overrideIcon());button.type='button';button.dataset.value=value;button.id=`${this.popup.id}-option-${this.buttons.length}`;button.setAttribute('role','option');
      const selected=value===this.select.value;button.classList.toggle('selected',selected);button.setAttribute('aria-selected',String(selected));button.setAttribute('aria-pressed',String(selected));
      button.onpointerdown=event=>event.preventDefault();button.onclick=()=>{this.setValue(value);this.close(true);this.select.dispatchEvent(new Event('change',{bubbles:true}));};
      button.onfocus=()=>{this.index=this.buttons.indexOf(button);this.highlight();};this.buttons.push(button);this.list.append(button);
    };
    if(this.allowBlank&&(!query||this.blankLabel.toLocaleLowerCase().includes(query)))add(this.blankLabel,'');
    let provider='';
    for(const model of visible){if(provider!==model.provider){provider=model.provider;const heading=node('div','model-provider-heading'),text=node('span','',providerName(provider));heading.append(providerLogo(provider),text);this.list.append(heading);}add(labelFor(model),model.key);}
    if(!this.models.some(model=>model.provider==='llamacpp')&&words.every(word=>'llama.cpp llamacpp local'.includes(word))){
      const heading=node('div','model-provider-heading');heading.append(providerLogo('llamacpp'),node('span','','llama.cpp'));this.list.append(heading,node('p','model-empty','No active model. Run llama-server on port 8080.'));
    }
    if(!this.buttons.length)this.list.append(node('p','model-empty','No matching models. Try a model name or provider.'));
    this.index=Math.max(0,this.buttons.findIndex(button=>button.dataset.value===this.select.value));this.highlight(false);
  }
  private highlight(scroll=true):void {
    for(const [index,button] of this.buttons.entries())button.classList.toggle('model-keyboard-active',index===this.index);
    const button=this.buttons[this.index];if(button){this.search.setAttribute('aria-activedescendant',button.id);if(scroll)button.scrollIntoView({block:'nearest'});}else this.search.removeAttribute('aria-activedescendant');
  }
  private readonly position=():void=>{
    if(ModelSelect.active!==this)return;
    if(!this.summary.isConnected||!this.summary.getClientRects().length){this.close(false);return;}
    const rect=this.summary.getBoundingClientRect(),width=Math.min(Math.max(rect.width,300),window.innerWidth-24),below=window.innerHeight-rect.bottom-14,above=rect.top-14;
    const height=Math.min(390,Math.max(below,above),window.innerHeight-24);
    this.popup.style.width=`${width}px`;this.popup.style.maxHeight=`${Math.max(120,height)}px`;this.popup.style.left=`${Math.max(12,Math.min(rect.left,window.innerWidth-width-12))}px`;
    const actual=this.popup.offsetHeight;this.popup.style.top=`${Math.max(12,below>=actual?rect.bottom+6:rect.top-actual-6)}px`;
  };
  private readonly outside=(event:PointerEvent)=>{if(event.target instanceof Node&&!this.popup.contains(event.target)&&!this.summary.contains(event.target))this.close(false);};
  private readonly focusOutside=(event:FocusEvent)=>{if(event.target instanceof Node&&!this.popup.contains(event.target)&&!this.summary.contains(event.target))this.close(false);};
  private readonly key=(event:KeyboardEvent)=>{if(event.key==='Escape'){event.preventDefault();event.stopImmediatePropagation();this.close(true);}};
  close(restore=false):void {
    this.element.open=false;if(ModelSelect.active!==this)return;
    ModelSelect.active=undefined;this.observer.disconnect();this.popup.remove();this.summary.setAttribute('aria-expanded','false');this.search.setAttribute('aria-expanded','false');this.search.removeAttribute('aria-activedescendant');
    document.removeEventListener('pointerdown',this.outside,true);document.removeEventListener('keydown',this.key,true);document.removeEventListener('focusin',this.focusOutside);window.removeEventListener('resize',this.position);document.removeEventListener('scroll',this.position,true);
    if(restore&&this.summary.isConnected)this.summary.focus({preventScroll:true});ModelSelect.onVisibilityChange();
  }
}
