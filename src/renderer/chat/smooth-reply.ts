import { ResponseFlow } from './response-flow.js';
import type { ResponseState } from '../../shared/chat/responses.js';
import { responseNotice } from '../../shared/chat/responses.js';

function reconcile(parent:Node,next:Node):void {
  const wanted=[...next.childNodes];
  for(let index=0;index<wanted.length;index++){
    const source=wanted[index]!,old=parent.childNodes[index];
    if(!old){parent.appendChild(source);continue;}
    if(old.nodeType!==source.nodeType||old.nodeName!==source.nodeName){parent.replaceChild(source,old);continue;}
    if(old.nodeType===Node.TEXT_NODE){if(old.nodeValue!==source.nodeValue)old.nodeValue=source.nodeValue;continue;}
    if(old instanceof Element&&source instanceof Element){
      if(source.hasAttribute('data-complete-answer')||source.tagName==='A'&&old.outerHTML!==source.outerHTML){parent.replaceChild(source,old);continue;}
      for(const attr of [...old.attributes])if(!source.hasAttribute(attr.name))old.removeAttribute(attr.name);
      for(const attr of [...source.attributes])if(old.getAttribute(attr.name)!==attr.value)old.setAttribute(attr.name,attr.value);
    }
    reconcile(old,source);
  }
  while(parent.childNodes.length>wanted.length)parent.lastChild!.remove();
}
export class SmoothReply {
  private flow=new ResponseFlow();
  private frame?:number;
  private shown='';
  private render:(text:string)=>HTMLElement=()=>document.createElement('div');
  private state?:ResponseState;
  private content=document.createElement('div');
  private notice=document.createElement('small');
  constructor(private bubble:HTMLElement){
    this.content.className='response-content';this.notice.className='response-notice';this.notice.hidden=true;
    bubble.replaceChildren(this.content,this.notice);
  }
  update(text:string,state:ResponseState|undefined,render:(text:string)=>HTMLElement):void {
    if(this.state!==state)this.shown='\u0000';
    this.render=render;this.state=state;this.flow.update(text,state==='streaming');
    this.notice.textContent=state?responseNotice(state):'';this.notice.hidden=!this.notice.textContent;
    this.bubble.dataset.responseState=state??'done';
    this.bubble.setAttribute('aria-busy',String(state==='streaming'));
    if(document.hidden||state!=='streaming'){
      this.dispose();this.paint(this.flow.finish());return;
    }
    if(!this.flow.pending){this.paint(this.flow.text);return;}
    if(this.frame===undefined)this.frame=requestAnimationFrame(()=>this.tick());
  }
  private tick():void {
    this.frame=undefined;
    this.paint(this.flow.advance());
  }
  private paint(text:string):void {
    if(text===this.shown&&this.content.childNodes.length)return;
    const transcript=this.bubble.closest<HTMLElement>('#transcript'),nearBottom=!!transcript&&transcript.scrollHeight-transcript.scrollTop-transcript.clientHeight<105,position=transcript?.scrollTop;
    const next=document.createElement('div');next.append(this.render(text));
    if(!this.flow.pending&&this.state!=='streaming')this.content.replaceChildren(...next.childNodes);
    else reconcile(this.content,next);
    this.shown=text;
    if(transcript)transcript.scrollTop=nearBottom?transcript.scrollHeight:position!;
  }
  invalidate():void {this.shown='\u0000';}
  dispose():void {if(this.frame!==undefined)cancelAnimationFrame(this.frame);this.frame=undefined;}
}
