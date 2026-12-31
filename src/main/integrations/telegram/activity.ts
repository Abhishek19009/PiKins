import { TelegramApiError, type TelegramApi } from './api.js';

export type ChatAction = 'typing' | 'upload_document' | 'upload_photo';

export class TelegramActivity {
  private controller=new AbortController();
  private timer?:ReturnType<typeof setInterval>;
  private pending=false;
  private lastAction?:ChatAction;
  private lastSent=-Infinity;
  private retryAt=0;
  constructor(private api:TelegramApi,private chatId:number,private action:()=>ChatAction|undefined,
    signal:AbortSignal,private now:()=>number=Date.now,private intervalMs=4000) {
    const stop=()=>this.stop();
    if(signal.aborted)this.stop();else signal.addEventListener('abort',stop,{once:true});
    this.controller.signal.addEventListener('abort',()=>signal.removeEventListener('abort',stop),{once:true});
  }
  start():void {
    if(this.controller.signal.aborted||this.timer)return;
    this.timer=setInterval(()=>{void this.refresh();},this.intervalMs);this.timer.unref();
    void this.refresh();
  }
  async refresh():Promise<void> {
    if(this.controller.signal.aborted||this.pending)return;
    let action:ChatAction|undefined;try{action=this.action();}catch{return;}
    if(!action){this.lastAction=undefined;return;}
    const now=this.now();
    if(now<this.retryAt||action===this.lastAction&&now-this.lastSent<this.intervalMs)return;
    this.pending=true;this.lastAction=action;this.lastSent=now;
    try {
      await this.api.call('sendChatAction',{chat_id:this.chatId,action},AbortSignal.any([this.controller.signal,AbortSignal.timeout(3500)]));
    }catch(error){
      this.retryAt=this.now()+Math.max(this.intervalMs,error instanceof TelegramApiError?error.retryAfter*1000:0);
      if(error instanceof TelegramApiError&&[401,403].includes(error.code))this.stop();
    }finally{this.pending=false;}
  }
  stop():void {clearInterval(this.timer);this.timer=undefined;this.controller.abort();}
}
