import type { AuthEventInfo, AuthMethodType, AuthPromptInfo } from '../../shared/contracts/ipc.js';

interface Bridge {
  send(action:string,payload?:unknown):Promise<unknown>;
  open(title:string,create:(body:HTMLElement)=>void|(()=>void)):void;
  close():void;
  connected():void;
  notify(message:string):void;
}
interface Attempt { id:string; providerId:string; type:AuthMethodType; finished:boolean; promptId?:string; status?:HTMLElement; notice?:string; }
const node=<K extends keyof HTMLElementTagNameMap>(tag:K,text='')=>{const item=document.createElement(tag);item.textContent=text;return item;};

export class ProviderAuth {
  private attempt?:Attempt;
  private replacing=false;
  constructor(private bridge:Bridge) {}
  get busy():boolean {return !!this.attempt;}
  async start(providerId:string,type:AuthMethodType):Promise<void> {
    if(this.attempt?.providerId===providerId&&this.attempt.type===type)return;
    this.cancel();
    const attempt:Attempt={id:crypto.randomUUID(),providerId,type,finished:false};this.attempt=attempt;
    this.waiting(attempt,'Starting provider sign-in…');
    try{
      const result=await this.bridge.send('auth:login',{providerId,type,loginId:attempt.id}) as {ok?:boolean;error?:string};
      if(this.attempt!==attempt)return;
      this.attempt=undefined;this.bridge.close();
      if(result?.ok)this.bridge.connected();else if(result?.error)this.bridge.notify(result.error);
    }catch(error){
      if(this.attempt!==attempt)return;
      this.attempt=undefined;this.bridge.close();this.bridge.notify(error instanceof Error?error.message:String(error));
    }
  }
  private abandon(attempt:Attempt,close:boolean):void {
    if(this.attempt!==attempt)return;
    this.attempt=undefined;
    if(!attempt.finished)void this.bridge.send('auth:cancel',{loginId:attempt.id}).catch(error=>this.bridge.notify(error instanceof Error?error.message:String(error)));
    if(close)this.bridge.close();
  }
  cancel():void {if(this.attempt)this.abandon(this.attempt,true);}
  dispose():void {this.cancel();}
  private show(attempt:Attempt,create:(body:HTMLElement)=>void):void {
    if(this.attempt!==attempt)return;
    this.replacing=true;
    try{this.bridge.open('Connect provider',body=>{
      create(body);
      const status=node('p',attempt.notice??'');status.setAttribute('role','status');attempt.status=status;body.append(status);
      const cancel=node('button','Cancel login');cancel.className='text-button';cancel.onclick=()=>this.abandon(attempt,true);body.append(cancel);
      return ()=>{if(!this.replacing)this.abandon(attempt,false);};
    });}finally{this.replacing=false;}
  }
  private waiting(attempt:Attempt,message:string):void {attempt.promptId=undefined;this.show(attempt,body=>body.append(node('p',message)));}
  prompt(info:AuthPromptInfo):void {
    const attempt=this.attempt;if(!attempt||info.loginId!==attempt.id||attempt.finished)return;
    attempt.promptId=info.id;
    this.show(attempt,body=>{
      body.append(node('p',info.message));
      const submit=async(value:string)=>{
        if(this.attempt!==attempt||attempt.promptId!==info.id)return;
        this.waiting(attempt,'Continuing provider sign-in…');
        try{await this.bridge.send('auth:answer',{id:info.id,value});}
        catch(error){if(this.attempt===attempt){this.bridge.notify(error instanceof Error?error.message:String(error));this.prompt(info);}}
      };
      if(info.kind==='select'){
        for(const option of info.options){const button=node('button',option.label);button.className='secondary';button.onclick=()=>void submit(option.id);body.append(button);}
      }else{
        const input=node('input');input.className='input';input.type=info.kind==='secret'?'password':'text';input.placeholder=info.placeholder??'';
        const next=node('button','Continue');next.className='primary';next.onclick=()=>void submit(input.value);
        input.onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();next.click();}};body.append(input,next);
        queueMicrotask(()=>{if(input.isConnected&&this.attempt===attempt&&attempt.promptId===info.id)input.focus();});
      }
    });
  }
  event(event:AuthEventInfo):void {
    const attempt=this.attempt;if(!attempt||event.loginId!==attempt.id)return;
    if(event.kind==='login_state'){
      if(event.state==='finished'){attempt.finished=true;this.waiting(attempt,'Finishing provider setup…');}
      return;
    }
    const message=event.kind==='device_code'?`Enter code ${event.userCode} at ${event.verificationUri}`:event.kind==='auth_url'?`${event.instructions??'Continue sign-in in your browser.'}\n${event.url}`:event.message;
    attempt.notice=message;if(attempt.status)attempt.status.textContent=message;
  }
}
