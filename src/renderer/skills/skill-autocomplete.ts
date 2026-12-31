import type { SkillInfo } from '../../shared/contracts/ipc.js';
import { skillQuery } from '../../shared/skills/skill-references.js';
export function skillLogo(skill:Pick<SkillInfo,'name'|'color'>):HTMLElement {
  const node=document.createElement('span');node.className='skill-logo';node.style.setProperty('--skill-color',/^#[a-f0-9]{6}$/i.test(skill.color)?skill.color:'#61748f');node.textContent=skill.name.split('-').slice(0,2).map(part=>part[0]).join('').toUpperCase();node.setAttribute('aria-hidden','true');return node;
}
export class SkillAutocomplete {
  private menu=document.createElement('div');private choices:SkillInfo[]=[];private range:ReturnType<typeof skillQuery>=null;private index=0;private dismissed='';private composing=false;
  private updateInput=()=>this.update();private blur=()=>this.close();private start=()=>{this.composing=true;this.close();};private end=()=>{this.composing=false;this.update();};
  private outside=(event:PointerEvent)=>{if(event.target instanceof Node&&event.target!==this.input&&!this.menu.contains(event.target))this.close();};
  private position=()=>{if(this.menu.hidden)return;const rect=this.input.getBoundingClientRect(),width=Math.min(390,window.innerWidth-24,Math.max(260,rect.width));this.menu.style.width=`${width}px`;this.menu.style.left=`${Math.max(12,Math.min(rect.left,window.innerWidth-width-12))}px`;this.menu.style.top=`${Math.max(12,rect.top-this.menu.offsetHeight-8)}px`;};
  private key=(event:KeyboardEvent)=>{
    if(event.isComposing||this.menu.hidden||event.ctrlKey||event.metaKey)return;
    if(['ArrowDown','ArrowUp','Enter','Tab','Escape'].includes(event.key)){event.preventDefault();event.stopImmediatePropagation();}
    if(event.key==='ArrowDown'||event.key==='ArrowUp'){this.index=(this.index+(event.key==='ArrowDown'?1:-1)+this.choices.length)%this.choices.length;this.highlight();}
    else if(event.key==='Enter'||event.key==='Tab')this.choose(this.index);
    else if(event.key==='Escape'){this.dismissed=`${this.input.value}:${this.input.selectionStart}`;this.close();}
  };
  constructor(private input:HTMLTextAreaElement,private catalog:()=>readonly SkillInfo[]){
    this.menu.className='mention-menu skill-menu';this.menu.hidden=true;this.menu.id=`skills-${crypto.randomUUID()}`;this.menu.setAttribute('role','listbox');this.menu.setAttribute('aria-label','Use an installed skill');
    input.setAttribute('aria-controls',[input.getAttribute('aria-controls'),this.menu.id].filter(Boolean).join(' '));input.setAttribute('aria-autocomplete','list');if(!input.hasAttribute('aria-expanded'))input.setAttribute('aria-expanded','false');
    for(const name of ['input','focus','click','keyup'])input.addEventListener(name,this.updateInput);input.addEventListener('keydown',this.key,true);input.addEventListener('blur',this.blur);input.addEventListener('compositionstart',this.start);input.addEventListener('compositionend',this.end);
  }
  update():void {
    if(this.composing||this.input.disabled||!this.input.isConnected||document.activeElement!==this.input){this.close();return;}
    const stamp=`${this.input.value}:${this.input.selectionStart}`;if(this.dismissed===stamp){this.close();return;}this.dismissed='';const range=skillQuery(this.input.value,this.input.selectionStart);
    const query=range?.query.toLowerCase()??'',choices=range?this.catalog().filter(s=>s.installed&&`${s.name} ${s.description}`.toLowerCase().includes(query)).sort((a,b)=>Number(!a.name.startsWith(query))-Number(!b.name.startsWith(query))||a.name.localeCompare(b.name)).slice(0,8):[];
    if(!range||!choices.length){this.close();return;}const signature=JSON.stringify([range,choices]);
    if(signature!==this.menu.dataset.signature){this.index=0;this.menu.dataset.signature=signature;this.menu.replaceChildren();choices.forEach((skill,index)=>{const option=document.createElement('button');option.type='button';option.className='mention-option skill-option';option.id=`${this.menu.id}-${index}`;option.setAttribute('role','option');option.dataset.skillId=skill.id;const copy=document.createElement('span'),name=document.createElement('strong'),description=document.createElement('small');name.textContent=`#${skill.name}`;description.textContent=skill.description;description.title=skill.description;copy.append(name,description);option.append(skillLogo(skill),copy);option.onpointerdown=e=>e.preventDefault();option.onclick=()=>this.choose(index);this.menu.append(option);});}
    this.range=range;this.choices=choices;if(this.menu.hidden){document.body.append(this.menu);this.menu.hidden=false;document.addEventListener('pointerdown',this.outside);window.addEventListener('resize',this.position);document.addEventListener('scroll',this.position,true);}this.input.setAttribute('aria-expanded','true');this.highlight();this.position();
  }
  private highlight(){[...this.menu.children].forEach((node,index)=>{node.classList.toggle('selected',index===this.index);node.setAttribute('aria-selected',String(index===this.index));});this.input.setAttribute('aria-activedescendant',`${this.menu.id}-${this.index}`);}
  private choose(index:number){const skill=this.choices[index],range=this.range;if(!skill||!range)return;const token=`#${skill.name}${/^\s/.test(this.input.value.slice(range.end))?'':' '}`;if(this.input.maxLength>0&&this.input.value.length-range.end+range.start+token.length>this.input.maxLength)return;this.input.setRangeText(token,range.start,range.end,'end');this.close();this.input.focus({preventScroll:true});this.input.dispatchEvent(new Event('input',{bubbles:true}));}
  close():void {const active=this.input.getAttribute('aria-activedescendant')?.startsWith(this.menu.id);this.menu.hidden=true;this.menu.remove();if(active){this.input.setAttribute('aria-expanded','false');this.input.removeAttribute('aria-activedescendant');}document.removeEventListener('pointerdown',this.outside);window.removeEventListener('resize',this.position);document.removeEventListener('scroll',this.position,true);}
  dispose():void {this.close();for(const name of ['input','focus','click','keyup'])this.input.removeEventListener(name,this.updateInput);this.input.removeEventListener('keydown',this.key,true);this.input.removeEventListener('blur',this.blur);this.input.removeEventListener('compositionstart',this.start);this.input.removeEventListener('compositionend',this.end);}
}
