export const STATUS_UPDATE_MS=120;
export const RESPONSE_UPDATE_MS=16;
type Timer=ReturnType<typeof setTimeout>;
interface Timers {now:()=>number;set:(callback:()=>void,delay:number)=>Timer;clear:(timer:Timer)=>void;}
const timers:Timers={now:Date.now,set:(callback,delay)=>setTimeout(callback,delay),clear:timer=>clearTimeout(timer)};

export class ChangeNotifier {
  private timer?:Timer;
  private dueAt=Infinity;
  constructor(private publish:()=>void,private clock:Timers=timers){}
  request(delay=STATUS_UPDATE_MS):void {
    const dueAt=this.clock.now()+delay;
    if(this.timer!==undefined&&this.dueAt<=dueAt)return;
    this.cancel();this.dueAt=dueAt;
    this.timer=this.clock.set(()=>{this.timer=undefined;this.dueAt=Infinity;this.publish();},delay);
  }
  cancel():void {
    if(this.timer!==undefined)this.clock.clear(this.timer);
    this.timer=undefined;this.dueAt=Infinity;
  }
}
