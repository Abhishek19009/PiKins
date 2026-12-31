import { randomBytes, timingSafeEqual } from 'node:crypto';
import { redactSecrets } from '../../security/redact.js';
import { attachmentName, ATTACHMENT_TOTAL_MAX_BYTES } from '../../../shared/media/attachments.js';
import type { TelegramState, TelegramIdentity } from '../../../shared/integrations/telegram/types.js';
import type { QnaBatch, QnaAnswer, Approval, Message } from '../../../shared/contracts/ipc.js';
import type { TaskEvent } from '../../../shared/contracts/task-events.js';
import { BotApi, TelegramApiError, messageChunks, telegramPhoto, type UploadOptions, type TelegramApi, type TelegramMessage, type TelegramUpdate, type TelegramUser } from './api.js';
import { validToken, type ConnectionStore, type TelegramConnection } from './storage.js';
import type { TelegramGateway, IncomingFile, TelegramReply } from './gateway.js';
import { telegramAnswer, formattedChunks } from './format.js';
import { TelegramActivity } from './activity.js';
import { TelegramResponseStream } from './response-stream.js';
import { responseNotice, type ResponseText } from '../../../shared/chat/responses.js';
import { DOCFOO_ID } from '../../../shared/docfoo/docfoo.js';
import { TelegramSyncQueue, syncMessageKey, syncArtifactsKey, type SyncStore, type SyncPart } from './sync-queue.js';
import { telegramRequest, type TelegramRecipient } from './request.js';

const nonce=()=>randomBytes(12).toString('base64url');
const delay=(ms:number,signal?:AbortSignal)=>new Promise<void>(resolve=>{if(signal?.aborted)return resolve();const done=()=>{clearTimeout(timer);signal?.removeEventListener('abort',done);resolve();};const timer=setTimeout(done,ms);signal?.addEventListener('abort',done,{once:true});});
const safe=(failure:unknown)=>redactSecrets(failure instanceof Error?failure.message:'Telegram operation failed.').slice(0,1500);
const identity=(user:TelegramUser,chatId:number):TelegramIdentity=>({userId:user.id,chatId,name:[user.first_name,user.last_name].filter(Boolean).join(' ').slice(0,160),username:user.username});
interface Pairing { code:string;expiresAt:number;candidate?:TelegramIdentity; }
interface Active { stream?:TelegramResponseStream;foregroundTaskId?:string;reports:Map<string,TelegramResponseStream>;reportDrafts:Map<string,ResponseText[]>;recipient:TelegramRecipient;controller:AbortController;backgroundController:AbortController;rootId?:string;result?:Promise<void>;artifacts:TaskEvent[];replies:TaskEvent[];sent:Set<string>;foregroundDone?:boolean;delivering?:Promise<void>;activity:string;presence?:TelegramActivity;uploading:false|'upload_document'|'upload_photo';inputErrorNotified?:boolean; }
interface Interaction { key:string;rootId:string;messageId?:number;approval?:Approval;batch?:QnaBatch;index:number;answers:QnaAnswer[];selected:string[];customReplyId?:number; needsRender?:boolean; }
interface Album { id:string;messages:TelegramMessage[];timer:ReturnType<typeof setTimeout>; }

export class TelegramService {
  onChange:()=>void=()=>{};
  private connection?:TelegramConnection;
  private api?:TelegramApi;
  private pairing?:Pairing;
  private pollController?:AbortController;
  private pollPromise?:Promise<void>;
  private active?:Active;
  private roots=new Map<string,Active>();
  private album?:Album;
  private interactions=new Map<string,Interaction>();
  private prompted=new Set<string>();
  private timer?:ReturnType<typeof setInterval>;
  private syncing=false;
  private outgoing=Promise.resolve();
  private deliveryController=new AbortController();
  private sending=0;
  private working=false;
  private disposed=false;
  private suspended=false;
  private recoveryNotice=false;
  private connected=false;
  private status='Not connected.';
  private unobserve:()=>void;
  private syncQueue?:TelegramSyncQueue;
  private syncIssue?:string;
  private draining?:Promise<void>;
  private historySync?:Promise<void>;
  private historySeeded=false;
  private picker?:{key:string;messageId:number;ids:string[]};
  constructor(private storage:ConnectionStore,private gateway:TelegramGateway,private apiFactory:(token:string)=>TelegramApi=token=>new BotApi(token),private now:()=>number=Date.now,private spacingMs=1050,private streamIntervalMs=1000,syncStore?:SyncStore){
    try{this.connection=storage.read();if(this.connection){this.api=apiFactory(this.connection.token);this.recoveryNotice=!!this.connection.interrupted;}}catch(error){this.status=safe(error);}
    try{this.syncQueue=new TelegramSyncQueue(syncStore);this.bindQueue();}catch(error){this.syncIssue=safe(error);}
    this.unobserve=gateway.observe(event=>{
      const active=this.roots.get(event.rootId);
      try{this.mirrorEvent(event,!!active);}catch(error){this.syncIssue=safe(error);this.onChange();}
      if(!active||active.backgroundController.signal.aborted)return;
      if(event.type==='response'&&event.response){
        if(event.taskId===active.foregroundTaskId&&!active.foregroundDone)active.stream?.update(event.response);
        else if(active.recipient!=='docfoo'&&event.exchangeId){
          const drafts=active.reportDrafts.get(event.exchangeId)??[],index=drafts.findIndex(item=>item.id===event.response!.id);
          if(index<0)drafts.push(event.response);else drafts[index]=event.response;active.reportDrafts.set(event.exchangeId,drafts);
          if(active.foregroundDone)this.reportStream(active,event.exchangeId).update(event.response);
        }
        return;
      }
      if(active.recipient==='docfoo')return;
      if(event.type==='artifacts')active.artifacts.push(event);
      else if(event.type==='reply'){active.replies.push(event);if(active.foregroundDone)void this.deliverReplies(active);}
      else if(event.activity)active.activity=event.activity;
    });
  }
  private selectedBot(){
    const id=this.connection?.recipient??'chief',bots=this.gateway.bots?.()??[];
    return bots.find(bot=>bot.id===id)||bots.find(bot=>bot.kind===id&&(id==='chief'||id==='docfoo'));
  }
  private selectedRecipient():TelegramRecipient {
    const bot=this.selectedBot();return bot?.kind==='docfoo'?'docfoo':bot?.id??this.connection?.recipient??'chief';
  }
  private recipientName(recipient=this.selectedRecipient()):string {
    const bot=(this.gateway.bots?.()??[]).find(bot=>bot.id===recipient||bot.kind===recipient&&(recipient==='chief'||recipient==='docfoo'));
    return redactSecrets(bot?.name??(recipient==='docfoo'?'DocFoo':recipient==='chief'?'Chief':this.gateway.botName(recipient)));
  }
  private bindQueue():void {
    const c=this.connection;if(c?.owner)this.syncQueue?.bind(`${c.botId}:${c.owner.userId}:${c.owner.chatId}`);
  }
  async setRecipient(raw:unknown):Promise<TelegramState> {
    if(!this.connection)throw new Error('Connect Telegram first.');
    if(this.working||this.active||this.album||this.roots.size||this.historySync)throw new Error('Finish or stop the current Telegram request and its delegated tasks before switching bots. Desktop work is not stopped.');
    if(typeof raw!=='string'||raw.length>100)throw new Error('Choose a bot with /bot or its unique @handle.');
    const value=raw.trim().replace(/^@/,'').toLocaleLowerCase(),bots=this.gateway.bots?.()??[];
    const reserved=value==='chief'||value==='docfoo'?bots.filter(bot=>bot.kind===value):[];
    const matches=reserved.length?reserved:bots.filter(bot=>[bot.id,bot.handle,bot.name].some(name=>name?.toLocaleLowerCase()===value));
    if(matches.length!==1)throw new Error(matches.length?'Several bots have that name. Use a unique @handle or /bot.':'That bot is unavailable. Use /bot to choose an existing bot.');
    const bot=matches[0]!;this.working=true;
    try{
      await this.gateway.select?.(bot.id);this.save({recipient:bot.id});this.onChange();
      if(this.connection.owner)await this.syncHistory();return this.state();
    }finally{this.working=false;this.onChange();}
  }
  private async showBotPicker(page=0,messageId?:number):Promise<void> {
    const bots=this.gateway.bots?.()??[];if(!bots.length){await this.sendText('No bots are available. Create a bot in PiKins first.');return;}
    const last=Math.max(0,Math.ceil(bots.length/8)-1);page=Math.max(0,Math.min(last,page));
    const key=nonce(),ids=bots.map(bot=>bot.id),start=page*8;
    const keyboard=bots.slice(start,start+8).map((bot,index)=>[{text:`${this.selectedBot()?.id===bot.id?'✓ ':''}${bot.name}${bot.handle?' · @'+bot.handle:''}`.slice(0,100),callback_data:`b:${key}:${start+index}`}]);
    const nav=[];if(page>0)nav.push({text:'‹ Previous',callback_data:`b:${key}:p${page-1}`});if(page<last)nav.push({text:'Next ›',callback_data:`b:${key}:p${page+1}`});if(nav.length)keyboard.push(nav);
    const result=await this.send(messageId?'editMessageText':'sendMessage',{...(messageId?{message_id:messageId}:{}),text:`Choose your PiKins bot · currently ${this.recipientName()}\nYou can also use /bot chief, /bot docfoo or /bot @handle.`,reply_markup:{inline_keyboard:keyboard}});
    if(result?.message_id||messageId)this.picker={key,ids,messageId:messageId??result!.message_id};
  }
  async syncHistory():Promise<void> {
    if(!this.connection?.owner||!this.gateway.history)return;
    if(!this.syncQueue)throw new Error(this.syncIssue??'Telegram sync storage is unavailable.');
    if(this.historySync)return this.historySync;
    const botId=this.selectedBot()?.id??this.selectedRecipient(),owner=this.connection.owner.userId,telegramId=this.connection.botId;
    this.historySync=(async()=>{
      const messages=await this.gateway.history!(botId);
      if(this.disposed||this.connection?.botId!==telegramId||this.connection?.owner?.userId!==owner)return;
      for(const message of messages)if(message.responseState!=='streaming'&&['user','assistant','files','images'].includes(message.role))this.queueMessage(botId,message);
      this.drainQueue();
    })().finally(()=>{this.historySync=undefined;this.onChange();});return this.historySync;
  }
  private terminalMessage(event:TaskEvent):Message|undefined {
    if(event.message)return event.message;
    if(event.response&&event.response.state!=='streaming')return {role:'assistant',text:event.response.text,time:event.response.time,responseState:event.response.state,
      ...(event.botId===DOCFOO_ID&&event.response.state==='done'?{docfooQueryId:event.response.id}:{})};
    return;
  }
  private mirrorEvent(event:TaskEvent,origin:boolean):void {
    if(this.disposed||!this.connection?.owner||!this.syncQueue)return;
    const message=this.terminalMessage(event);
    if(origin){
      const keys=message?[syncMessageKey(event.botId,message),...(message.files??[]).map(ref=>syncArtifactsKey(event.botId,ref)),...(message.images??[]).map(ref=>syncArtifactsKey(event.botId,ref))]:[];
      if(event.type==='artifacts')keys.push(...[...event.files??[],...event.images??[]].map(ref=>syncArtifactsKey(event.botId,ref)));
      this.syncQueue.remember(keys);return;
    }
    if(!this.gateway.bots||event.botId!==(this.selectedBot()?.id??this.selectedRecipient()))return;
    if(message&&event.chatVisible!==false)this.queueMessage(event.botId,message);
    if(event.type==='artifacts')this.queueMessage(event.botId,{role:'files',text:'',files:event.files,images:event.images,time:this.now()});
    this.drainQueue();
  }
  private queueMessage(botId:string,message:Message):void {
    const queue=this.syncQueue;if(!queue||!this.connection?.owner)return;
    const key=syncMessageKey(botId,message);if(queue.has(key))return;
    const parts:SyncPart[]=[];
    if((message.role==='user'||message.role==='assistant')&&message.text.trim()){
      const name=this.recipientName(botId),notice=message.responseState?responseNotice(message.responseState):'';
      let reply:TelegramReply=message.text;try{reply=this.gateway.reply?.(message)??reply;}catch{}
      const text=redactSecrets(typeof reply==='string'?reply:reply.text)+(notice?'\n\n'+notice:''),figures=typeof reply==='string'?undefined:reply.docfoo.figures;
      let labelled=false;
      for(const part of telegramAnswer(text,figures)){
        if(part.kind==='text'){
          const prefix=labelled?'':`${message.role==='user'?'You · ':''}${name}\n\n`;labelled=true;
          for(const chunk of formattedChunks(prefix+part.text,part.entities.map(entity=>({...entity,offset:entity.offset+prefix.length}))))parts.push({kind:'text',...chunk});
        }else if(typeof reply!=='string')parts.push({kind:'figure',queryId:reply.docfoo.queryId,path:part.path,caption:part.caption});
      }
    }
    queue.add({key,botId,parts});
    for(const ref of [...message.files??[],...message.images??[]]){
      const attachmentKey=syncArtifactsKey(botId,ref);
      queue.add({key:attachmentKey,botId,parts:[{kind:'kind' in ref?'file':'image',id:ref.id,name:ref.name}]});
    }
    queue.remember([key]);this.onChange();
  }
  private drainQueue():void {
    if(this.draining||this.active||this.disposed||this.suspended||!this.connected||!this.connection?.enabled||!this.connection.owner||!this.syncQueue?.size||this.deliveryController.signal.aborted)return;
    const queue=this.syncQueue;
    this.draining=(async()=>{
      while(queue.first&&this.connected&&this.connection?.enabled&&!this.active&&!this.suspended&&!this.deliveryController.signal.aborted){
        const item=queue.first;
        if(item.attempting){queue.advance();this.syncIssue='A previous chat delivery was interrupted. Its uncertain part was not repeated; check both chats.';continue;}
        const part=item.parts[item.cursor]!;queue.attempting();
        try{
          if(part.kind==='text'){
            try{await this.send('sendMessage',{text:part.text,entities:part.entities,link_preview_options:{is_disabled:true}});}
            catch(error){if(!(error instanceof TelegramApiError)||error.code!==400||!part.entities.length)throw error;await this.send('sendMessage',{text:part.text,link_preview_options:{is_disabled:true}});}
          }else if(part.kind==='figure'){
            if(!this.gateway.readDocfooFigure)throw new Error('DocFoo figure access is unavailable.');
            const file=this.gateway.readDocfooFigure(part.queryId,part.path);await this.upload(file.name,file.bytes,undefined,{kind:telegramPhoto(file.bytes)?'photo':'document',caption:part.caption});
          }else {
            const file=part.kind==='file'?this.gateway.readFile(item.botId,part.id):this.gateway.readImage(item.botId,part.id);
            await this.upload(file.name,file.bytes,undefined,part.kind==='image'?{kind:telegramPhoto(file.bytes)?'photo':'document',caption:part.name}:undefined);
          }
          queue.advance();
        }catch(error){
          if(error instanceof TelegramApiError&&error.code===429)queue.retry();
          else if(!this.deliveryController.signal.aborted)queue.advance();
          this.syncIssue=`Chat sync delivery issue: ${safe(error)} Uncertain deliveries are not repeated; unattempted messages stay queued.`;this.onChange();break;
        }
        this.onChange();
      }
    })().catch(error=>{this.syncIssue=safe(error);this.onChange();}).finally(()=>{this.draining=undefined;this.onChange();});
  }
  get busy():boolean{return !!this.active||this.roots.size>0||!!this.album||this.working||this.sending>0||!!this.historySync||!!this.draining;}
  state():TelegramState{
    if(this.pairing&&this.pairing.expiresAt<=this.now()){this.pairing=undefined;this.status='Pairing expired. Generate a new QR code.';}
    const c=this.connection;
    return {configured:!!c,enabled:!!c?.enabled,secureStorage:this.storage.available(),connected:this.connected,busy:this.busy,status:this.status,botUsername:c?.botUsername,owner:c?.owner,
      recipient:this.selectedBot()?.id??c?.recipient??'chief',bots:this.gateway.bots?.(),pendingMessages:this.syncQueue?.size??0,syncIssue:this.syncIssue,
      pairing:this.pairing?{url:this.pairing.candidate?undefined:`https://t.me/${c!.botUsername}?start=${this.pairing.code}`,expiresAt:this.pairing.expiresAt,candidate:this.pairing.candidate}:undefined};
  }
  private save(change:Partial<TelegramConnection>):void{
    if(!this.connection)throw new Error('Configure a bot first.');const next={...this.connection,...change};this.storage.save(next);this.connection=next;
  }
  start():void{
    if(this.disposed||this.suspended||this.pollPromise||!this.connection?.enabled||!this.api)return;
    if(this.deliveryController.signal.aborted)this.deliveryController=new AbortController();
    const controller=new AbortController();this.pollController=controller;this.historySeeded=false;
    this.status=this.connection.owner?'Connecting to Telegram…':'No owner paired. Generate a pairing QR in Settings.';
    this.timer=setInterval(()=>{void this.syncInteractions();this.drainQueue();},750);
    this.pollPromise=this.poll(controller.signal).finally(()=>{this.connected=false;this.pollPromise=undefined;clearInterval(this.timer);this.timer=undefined;this.onChange();});this.onChange();
    void this.api.call('setMyCommands',{scope:{type:'all_private_chats'},commands:[{command:'bot',description:'Choose Chief, DocFoo or another teammate'},{command:'sync',description:'Sync the recent desktop conversation'},{command:'status',description:'Show current request and delegated task status'},{command:'stop',description:'Stop current request, or /stop TASK_ID'},{command:'help',description:'Attachments, approvals and usage help'}]},this.deliveryController.signal).catch(()=>{});
  }
  private async poll(signal:AbortSignal):Promise<void>{
    let failures=0;
    while(!signal.aborted){
      try{
        const updates=await this.api!.call<TelegramUpdate[]>('getUpdates',{offset:this.connection!.offset,timeout:25,allowed_updates:['message','callback_query']},signal);
        if(signal.aborted)break;
        this.connected=true;failures=0;this.drainQueue();if(!this.historySeeded&&this.connection?.owner){this.historySeeded=true;void this.syncHistory().catch(error=>{this.syncIssue=safe(error);this.onChange();});}this.status=this.connection?.owner?'Connected. Private owner chat only.':this.pairing?.candidate?'Confirm your Telegram account on this computer.':this.pairing?'Ready to pair. Scan the QR code.':'No owner paired. Generate a pairing QR in Settings.';this.onChange();
        if(this.recoveryNotice&&!this.active&&this.connection?.owner){await this.sendText('PiKins restarted while a request was pending. It was not replayed; completed actions may already have happened. Check the desktop history before retrying.');this.save({interrupted:false});this.recoveryNotice=false;}
        for(const update of updates){
          if(signal.aborted)break;
          try{await this.handleUpdate(update);}catch(error){
            this.status=safe(error);this.onChange();
            if(this.connection!.offset<=update.update_id){
              this.status='Cannot save Telegram updates. Connection stopped to prevent duplicate execution. Check local storage, then Pause/Resume.';
              this.connected=false;this.pollController?.abort();this.onChange();break;
            }
          }
        }
      }catch(error){
        if(signal.aborted)break;this.connected=false;this.status=safe(error);this.onChange();
        if(error instanceof TelegramApiError&&(error.code===401||error.code===409))break;
        failures++;await delay(error instanceof TelegramApiError&&error.retryAfter?error.retryAfter*1000:Math.min(30000,1000*2**Math.min(failures,5)),signal);
      }
    }
  }
  async configure(raw:unknown):Promise<TelegramState>{
    if(this.busy)throw new Error('Finish or stop the Telegram task before changing the connection.');
    if(!validToken(raw))throw new Error('Enter the bot token supplied by BotFather, not your Telegram account credentials.');
    if(!this.storage.available())throw new Error('OS secure storage is unavailable.');
    this.working=true;
    try{
      const api=this.apiFactory(raw),bot=await api.call<TelegramUser>('getMe');
      if(!bot.is_bot||!bot.username||!/^[A-Za-z0-9_]{5,64}$/.test(bot.username)||!Number.isSafeInteger(bot.id)||bot.id<=0)throw new Error('This token does not identify a Telegram bot.');
      const webhook=await api.call<{url:string}>('getWebhookInfo');if(webhook.url)throw new Error('This bot has an existing webhook. Use a dedicated bot or remove that webhook first.');
      await this.pause();
      const same=this.connection?.botId===bot.id;
      const connection:TelegramConnection={token:raw,botId:bot.id,botUsername:bot.username,enabled:true,offset:same?this.connection!.offset:0,owner:same?this.connection?.owner:undefined,recipient:'chief'};
      if(!same)this.syncQueue?.reset();
      this.storage.save(connection);this.connection=connection;this.api=api;this.pairing=undefined;this.bindQueue();
      this.start();
      if(!connection.owner)this.newPairing();return this.state();
    }finally{this.working=false;this.onChange();}
  }
  newPairing():TelegramState{
    if(!this.connection||this.connection.owner)throw new Error('Disconnect the paired owner before pairing another account.');
    this.save({enabled:true});this.pairing={code:nonce(),expiresAt:this.now()+5*60_000};this.start();this.status='Ready to pair. Scan the QR code.';this.onChange();return this.state();
  }
  async confirmPairing():Promise<TelegramState>{
    if(!this.connection?.enabled)throw new Error('Resume Telegram before confirming the account.');
    const pairing=this.pairing;if(!pairing?.candidate||pairing.expiresAt<=this.now())throw new Error('Pairing expired. Generate a new QR code.');
    this.save({owner:pairing.candidate,recipient:'chief'});this.bindQueue();this.pairing=undefined;this.status='Connected. Private owner chat only.';
    await this.sendText(`Connected to PiKins · ${this.recipientName()}. Use /bot to choose Chief, DocFoo or a teammate, and /sync to bring in the recent desktop chat. New messages and supported shared attachments synchronize in both directions. Desktop-started approvals stay on the desktop. /status shows work; /stop stops your current Telegram request.`);
    await this.syncHistory();this.onChange();return this.state();
  }
  async setEnabled(enabled:boolean):Promise<TelegramState>{
    if(!this.connection)throw new Error('Configure a bot first.');
    if(!enabled)await this.stop();this.save({enabled});if(enabled)this.start();else this.status='Paused. No messages will be processed.';this.onChange();return this.state();
  }
  async disconnect():Promise<TelegramState>{await this.stop();this.syncQueue?.reset();this.storage.save(undefined);this.connection=undefined;this.api=undefined;this.pairing=undefined;this.picker=undefined;this.syncIssue=undefined;this.status='Disconnected. Local credentials, pairing and sync queue removed.';this.onChange();return this.state();}
  suspend():()=>void {
    if(this.busy)throw new Error('Finish or stop Telegram work before Backup or Restore.');
    this.suspended=true;void this.pause();
    return ()=>{this.suspended=false;if(this.pollPromise)void this.pollPromise.finally(()=>this.start());else this.start();};
  }
  async pause():Promise<void>{this.pollController?.abort();await this.pollPromise;this.pollController=undefined;}
  async stopTask():Promise<void>{
    if(this.album){clearTimeout(this.album.timer);this.album=undefined;this.save({interrupted:false});}
    const active=this.active;active?.controller.abort();if(active?.result)await active.result;
  }
  private async stop():Promise<void>{
    this.deliveryController.abort();await this.pause();
    const roots=[...this.roots.values()];
    for(const active of roots){active.backgroundController.abort();for(const task of this.gateway.tasks?.(active.rootId!)??[])if(task.status==='pending'||task.status==='running')this.gateway.cancelTask?.(active.rootId!,task.id);}
    await this.stopTask();await Promise.allSettled(roots.map(item=>item.delivering??Promise.resolve()));await this.draining;await this.historySync?.catch(()=>{});await this.outgoing;
    for(const active of roots){active.stream?.dispose();for(const stream of active.reports.values())stream.dispose();}
    this.roots.clear();this.interactions.clear();this.prompted.clear();if(this.connection)this.save({interrupted:false});
  }
  async dispose():Promise<void>{this.disposed=true;this.unobserve();await this.stop();}
  private authorized(user:TelegramUser|undefined,chat:{id:number;type:string}|undefined):boolean{
    const owner=this.connection?.owner;return !!owner&&!!user&&!user.is_bot&&chat?.type==='private'&&user.id===owner.userId&&chat.id===owner.chatId;
  }
  async handleUpdate(update:TelegramUpdate):Promise<void>{
    if(this.disposed||this.suspended||!this.connection?.enabled)return;
    if(!Number.isSafeInteger(update.update_id)||update.update_id<0||update.update_id<this.connection.offset)return;
    this.save({offset:update.update_id+1});
    if(update.callback_query){await this.callback(update.callback_query);return;}
    const message=update.message;if(!message||message.chat.type!=='private'||!message.from||message.from.is_bot||message.chat.id!==message.from.id)return;
    const start=/^\/start(?:@\w+)?\s+([\w-]+)$/.exec(message.text??'');
    if(start&&!this.connection?.owner){
      const pair=this.pairing;
      if(pair&&!pair.candidate&&pair.expiresAt>this.now()&&start[1]!.length===pair.code.length&&timingSafeEqual(Buffer.from(start[1]!),Buffer.from(pair.code))){
        pair.candidate=identity(message.from,message.chat.id);pair.code='';this.status='Confirm your Telegram account on this computer.';this.onChange();
        await this.sendText('Almost connected. Confirm this Telegram account in PiKins on your computer.',message.chat.id);
      }
      return;
    }
    if(!this.authorized(message.from,message.chat))return;
    if(this.now()-message.date*1000>10*60_000){await this.sendText('This message arrived more than 10 minutes ago and was not executed. Resend it if you still want it processed.');return;}
    const text=message.text??'';
    const botCommand=/^\/bot(?:@\w+)?(?:\s+(.+?))?\s*$/i.exec(text);
    if(botCommand){
      try{if(botCommand[1]){await this.setRecipient(botCommand[1]);await this.sendText(`Now chatting with ${this.recipientName()}. /sync refreshes this bot’s recent desktop chat.`);}else await this.showBotPicker();}
      catch(error){await this.sendText(safe(error));}return;
    }
    if(/^\/sync(?:@\w+)?\s*$/i.test(text)){
      try{await this.syncHistory();await this.sendText(`Synced ${this.recipientName()}’s recent desktop conversation. ${this.syncQueue?.size??0} message(s) waiting for delivery; previously synchronized messages are not repeated.`);}catch(error){await this.sendText(safe(error));}return;
    }
    const stopCommand=/^\/stop(?:@\w+)?(?:\s+([\w-]+))?\s*$/.exec(text);
    if(stopCommand){
      if(stopCommand[1]){const id=stopCommand[1],root=[...this.roots.keys()].find(rootId=>this.gateway.tasks?.(rootId).some(task=>task.id===id));const stopped=root&&this.gateway.cancelTask?.(root,id);await this.sendText(stopped?`Stopping task ${id}. Completed external actions are not undone.`:'That task is not running in this Telegram conversation.');}
      else {const running=!!this.active||!!this.album,docfoo=this.active?.recipient==='docfoo';void this.stopTask();await this.sendText(running?docfoo?'Stopping DocFoo’s current query. Other desktop work and detached tasks keep running.':`Stopping ${this.recipientName(this.active?.recipient)}’s current response. Detached tasks keep running; use /status and /stop TASK_ID to cancel one.`:'No foreground Telegram request is running. Detached tasks can be stopped with /stop TASK_ID.');}
      return;
    }
    if(/^\/status(?:@\w+)?\s*$/.test(text)){
      const tasks=[...this.roots.keys()].flatMap(rootId=>this.gateway.tasks?.(rootId)??[]),background=tasks.filter(task=>task.status==='pending'||task.status==='running'||task.reportStatus==='pending'||task.reportStatus==='delivering');
      const status=this.active?this.active.controller.signal.aborted?`Stopping ${this.active.recipient==='docfoo'?'DocFoo’s query':this.recipientName(this.active.recipient)+'’s response'}…`:this.active.activity:this.album?'Collecting attachments…':background.length?'Chief is available. Delegated work continues.':'No Telegram task is running. PiKins is connected; a new request queues if its recipient is busy on the desktop.';
      await this.sendText(status+(background.length?'\n\nDetached tasks (use /stop TASK_ID):\n'+background.map(task=>`${task.id}: ${task.to?.name??'Teammate'}: ${task.status}${task.reportStatus?`; Chief update ${task.reportStatus}`:''}`).join('\n'):''));return;
    }
    if(/^\/(start|help)(?:@\w+)?(?:\s|$)/.test(text)){
      await this.sendText(`Chatting with ${this.recipientName()} in its existing PiKins conversation. /bot opens the bot picker; /bot chief, /bot docfoo or /bot @handle switches directly. /sync populates the recent desktop chat without repeating messages. New desktop messages synchronize automatically, even when Telegram is closed. Select DocFoo to query its indexed collection directly with ordinary text; incoming attachments are ignored. Other bots accept supported photos/documents with a caption. /stop stops the Telegram request; /status lists delegated work; /stop TASK_ID cancels one. Desktop-started approvals/questions stay in the app. Only your paired private chat is accepted.`);
      if(/^\/start/.test(text))await this.syncHistory();return;
    }
    const custom=[...this.interactions.values()].find(item=>item.customReplyId===message.reply_to_message?.message_id);
    if(custom&&text.trim()){
      if(!this.live(custom)){await this.sendText('That question is no longer waiting.');return;}
      if(text.length>2000){await this.sendText('Please shorten your answer to 2,000 characters.');return;}
      const question=custom.batch!.questions[custom.index]!;custom.answers.push({questionId:question.id,values:question.multiple?[...custom.selected]:[],custom:redactSecrets(text.trim())});custom.index++;custom.selected=[];custom.customReplyId=undefined;await this.showQuestion(custom);return;
    }
    if(/^\/[a-z][a-z0-9_]*(?:@\w+)?(?:\s|$)/i.test(text)){await this.sendText('Supported commands: /bot, /sync, /status, /stop and /help. Send ordinary text to chat with the selected bot.');return;}
    if(this.active){await this.sendText(this.active.recipient==='docfoo'?'DocFoo is working on your current query. Wait for its answer, or use /stop before sending another request.':`${this.recipientName(this.active.recipient)} is working on your current task. Answer its question/approval, or use /stop before sending another request.`);return;}
    if(message.media_group_id){
      if(this.album&&this.album.id!==message.media_group_id){await this.sendText('Please wait for the current attachment batch to finish.');return;}
      if(!this.album){this.save({interrupted:true});this.album={id:message.media_group_id,messages:[],timer:setTimeout(()=>{},0)};}
      this.album.messages.push(message);clearTimeout(this.album.timer);
      this.album.timer=setTimeout(()=>{const messages=this.album!.messages;this.album=undefined;this.launch(messages);},1000);return;
    }
    if(this.album){await this.sendText('Your attachment album is being collected. Add instructions as its caption.');return;}
    if(!text.trim()&&!message.caption?.trim()&&!message.document&&!message.photo){await this.sendText('Use text, photos, or document files. Voice, video and stickers are not supported.');return;}
    this.launch([message]);
  }
  private launch(messages:TelegramMessage[]):void{
    if(this.active)return;
    this.save({interrupted:true});
    const active:Active={recipient:this.selectedRecipient(),controller:new AbortController(),backgroundController:new AbortController(),artifacts:[],replies:[],sent:new Set(),reports:new Map(),reportDrafts:new Map(),activity:'Receiving your request…',uploading:false};this.active=active;this.onChange();
    active.presence=new TelegramActivity(this.api!,this.connection!.owner!.chatId,()=>{
      if(this.active!==active||this.disposed||active.controller.signal.aborted)return;
      if(active.uploading)return active.uploading;
      if(active.rootId){const pending=this.gateway.pending(active.rootId);if(pending.approvals.length||pending.questions.length)return;}
      return 'typing';
    },AbortSignal.any([active.controller.signal,this.deliveryController.signal]),this.now);
    active.presence.start();
    active.result=this.execute(active,messages).finally(()=>{
      active.presence?.stop();if(this.active===active)this.active=undefined;active.foregroundDone=true;
      for(const [id,drafts] of active.reportDrafts)for(const response of drafts)this.reportStream(active,id).update(response);
      void this.deliverReplies(active);this.releaseRoot(active);
      try{this.save({interrupted:this.roots.size>0||!!this.album});}catch(error){this.status=safe(error);}this.drainQueue();this.onChange();
    });
  }
  private async execute(active:Active,messages:TelegramMessage[]):Promise<void>{
    try{
      const text=messages.map(message=>message.text??message.caption??'').filter(Boolean).join('\n\n'),request=telegramRequest(text,active.recipient);
      active.recipient=request.recipient;
      if(text.length>12000)throw new Error('Please keep task instructions below 12,000 characters.');
      if(request.recipient==='docfoo'&&!request.text.trim())throw new Error('Add a question for DocFoo. Incoming attachments are ignored; scan/import documents on the desktop.');
      active.activity=request.recipient==='docfoo'?'DocFoo is querying your selected collection…':'Downloading and validating your attachments…';
      const files:IncomingFile[]=[];let total=0;
      if(request.recipient!=='docfoo'){
        if(messages.length>16)throw new Error('Attach at most 16 files per task.');
        for(const message of messages){
          active.controller.signal.throwIfAborted();const photo=message.photo?.at(-1),file=message.document??photo;if(!file)continue;
          const name=attachmentName(message.document?.file_name??(photo?'Photo.jpg':'Attachment.txt'));
          const bytes=await this.api!.download(file,name,active.controller.signal);total+=bytes.length;if(total>ATTACHMENT_TOTAL_MAX_BYTES)throw new Error('Attachments must total at most 64 MB per task.');files.push({name,bytes});
        }
      }
      active.controller.signal.throwIfAborted();
      const run=this.gateway.begin(redactSecrets(request.text),files,active.controller.signal,request.recipient);active.rootId=run.rootId;active.foregroundTaskId=run.taskId??run.rootId;active.stream=this.responseStream(active.controller.signal);this.roots.set(run.rootId,active);active.activity=run.activity??(request.recipient==='docfoo'?'DocFoo is working…':`${this.recipientName(request.recipient)} is working…`);
      const answer=await run.result;
      if(active.controller.signal.aborted)throw new Error('Stopped.');
      active.activity=request.recipient==='docfoo'?'Delivering DocFoo’s answer…':`Delivering ${this.recipientName(request.recipient)}’s reply and attachments…`;
      const streamed=await active.stream!.finish(answer);
      await this.sendAnswer(answer,active.controller.signal,streamed);
      if(request.recipient!=='docfoo')await this.deliverArtifacts(active,active.controller.signal);
    }catch(error){
      active.presence?.stop();
      const stopped=active.controller.signal.aborted;
      await active.stream?.interrupt(stopped?'stopped':'failed');
      await this.sendText(stopped?'Stopped. Completed actions are not undone.':`Couldn’t finish: ${safe(error)}`).catch(()=>{});
    }
  }
  private releaseRoot(active:Active):void{
    if(!active.rootId||!active.foregroundDone||active.delivering||active.replies.length||this.gateway.background?.(active.rootId))return;
    active.stream?.dispose();for(const stream of active.reports.values())stream.dispose();
    this.roots.delete(active.rootId);
    for(const [key,item] of this.interactions)if(item.rootId===active.rootId)this.interactions.delete(key);
    for(const id of this.prompted)if(id.startsWith(active.rootId+':'))this.prompted.delete(id);
    if(this.connection)this.save({interrupted:this.roots.size>0||!!this.active||!!this.album});this.onChange();
  }
  private async deliverArtifacts(active:Active,signal:AbortSignal):Promise<void>{
    for(const event of active.artifacts.splice(0))for(const ref of [...(event.files??[]),...(event.images??[])]){
      signal.throwIfAborted();const key=`${event.botId}:${ref.id}`;if(active.sent.has(key))continue;active.sent.add(key);
      try{const file='kind' in ref?this.gateway.readFile(event.botId,ref.id):this.gateway.readImage(event.botId,ref.id);await this.upload(file.name,file.bytes,signal);}
      catch(error){signal.throwIfAborted();await this.sendText(`Could not deliver ${ref.name}: ${safe(error)} It remains available in PiKins.`);}
    }
  }
  private deliverReplies(active:Active):Promise<void>{
    if(!active.foregroundDone||active.delivering||!active.replies.length||active.backgroundController.signal.aborted)return active.delivering??Promise.resolve();
    let currentStream:TelegramResponseStream|undefined;
    active.delivering=Promise.resolve().then(async()=>{
      while(active.replies.length){
        active.backgroundController.signal.throwIfAborted();const event=active.replies.shift()!;
        const answer=event.text??'A delegated task finished. Check Chief in PiKins for its result.',stream=event.exchangeId?active.reports.get(event.exchangeId):undefined;
        currentStream=stream;const streamed=stream?await stream.finish(answer):false;
        await this.sendAnswer(answer,active.backgroundController.signal,streamed);
        if(event.exchangeId){active.reports.delete(event.exchangeId);active.reportDrafts.delete(event.exchangeId);}
        await this.deliverArtifacts(active,active.backgroundController.signal);
      }
    }).catch(async error=>{await currentStream?.interrupt('failed');if(!this.disposed&&!this.deliveryController.signal.aborted){this.status=`Could not deliver a Chief follow-up: ${safe(error)} Check PiKins.`;this.onChange();}}).finally(()=>{active.delivering=undefined;this.releaseRoot(active);if(active.replies.length&&!this.deliveryController.signal.aborted)void this.deliverReplies(active);});
    return active.delivering;
  }
  private responseStream(signal:AbortSignal):TelegramResponseStream {
    return new TelegramResponseStream((method,payload,currentSignal)=>this.send(method,payload,undefined,currentSignal),AbortSignal.any([signal,this.deliveryController.signal]),this.streamIntervalMs,error=>{
      this.status=`Live reply delivery failed: ${safe(error)} Check PiKins for the answer.`;this.onChange();
    });
  }
  private reportStream(active:Active,id:string):TelegramResponseStream {
    let stream=active.reports.get(id);if(!stream){stream=this.responseStream(active.backgroundController.signal);active.reports.set(id,stream);}return stream;
  }
  private enqueue<T>(operation:()=>Promise<T>):Promise<T>{
    const signal=this.deliveryController.signal;
    this.sending++;const pending=this.outgoing.then(()=>{signal.throwIfAborted();return operation();});this.outgoing=pending.then(()=>{},()=>{}).then(()=>delay(this.spacingMs,signal));
    return pending.finally(()=>{this.sending--;});
  }
  private async send(method:string,payload:Record<string,unknown>,chatId=this.connection?.owner?.chatId,signal?:AbortSignal):Promise<TelegramMessage|undefined>{
    if(!this.api||chatId===undefined)return;
    const api=this.api,combined=signal?AbortSignal.any([signal,this.deliveryController.signal]):this.deliveryController.signal;
    return this.enqueue(async()=>{
      combined.throwIfAborted();
      try{return await api.call<TelegramMessage>(method,{chat_id:chatId,...payload},combined);}
      catch(error){if(error instanceof TelegramApiError&&error.code===429){await delay(Math.min(error.retryAfter||2,60)*1000,combined);combined.throwIfAborted();return api.call<TelegramMessage>(method,{chat_id:chatId,...payload},combined);}throw error;}
    });
  }
  private async sendText(text:string,chatId?:number):Promise<void>{for(const chunk of messageChunks(text))await this.send('sendMessage',{text:chunk},chatId);}
  private async sendAnswer(reply:TelegramReply,signal:AbortSignal,figuresOnly=false):Promise<void>{
    const text=redactSecrets(typeof reply==='string'?reply:reply.text),docfoo=typeof reply==='string'?undefined:reply.docfoo;
    for(const part of telegramAnswer(text,docfoo?.figures)){
      signal.throwIfAborted();
      if(part.kind==='text'){
        if(figuresOnly||!part.text.trim())continue;
        const payload={text:part.text,link_preview_options:{is_disabled:true}};
        try{await this.send('sendMessage',{...payload,...(part.entities.length?{entities:part.entities}:{})},undefined,signal);}
        catch(error){
          signal.throwIfAborted();
          if(!(error instanceof TelegramApiError)||error.code!==400||!part.entities.length)throw error;
          await this.send('sendMessage',payload,undefined,signal);
        }
      }else{
        try{
          if(!docfoo||!this.gateway.readDocfooFigure)throw new Error('DocFoo figure access is unavailable.');
          const file=this.gateway.readDocfooFigure(docfoo.queryId,part.path),kind=telegramPhoto(file.bytes)?'photo':'document';
          await this.upload(file.name,file.bytes,signal,{kind,caption:redactSecrets(part.caption)});
        }catch(error){signal.throwIfAborted();await this.sendText(`Could not deliver ${part.caption}: ${safe(error)} It remains available in DocFoo’s desktop history.`);}
      }
    }
  }
  private upload(name:string,bytes:Buffer,signal?:AbortSignal,options?:UploadOptions):Promise<void>{
    const combined=signal?AbortSignal.any([signal,this.deliveryController.signal]):this.deliveryController.signal;
    const api=this.api!,chatId=this.connection!.owner!.chatId;
    return this.enqueue(async()=>{
      combined.throwIfAborted();const active=this.active;
      const presence=(photo:boolean)=>{if(active){active.uploading=photo?'upload_photo':'upload_document';void active.presence?.refresh();}};
      const upload=async(value?:UploadOptions)=>{
        combined.throwIfAborted();presence(value?.kind==='photo');
        try{await api.upload(chatId,name,bytes,combined,value);}
        catch(error){if(!(error instanceof TelegramApiError)||error.code!==429)throw error;await delay(Math.min(error.retryAfter||2,60)*1000,combined);combined.throwIfAborted();await api.upload(chatId,name,bytes,combined,value);}
      };
      try{
        try{await upload(options);}
        catch(error){
          if(options?.kind!=='photo'||!(error instanceof TelegramApiError)||error.code!==400)throw error;
          await upload({...options,kind:'document'});
        }
      }finally{if(active)active.uploading=false;}
    });
  }
  private live(item:Interaction):boolean{
    const active=this.roots.get(item.rootId);
    if(!active||active.backgroundController.signal.aborted||this.deliveryController.signal.aborted)return false;
    const pending=this.gateway.pending(item.rootId);
    return item.approval?pending.approvals.some(a=>a.id===item.approval!.id):pending.questions.some(q=>q.id===item.batch!.id&&q.botId===item.batch!.botId);
  }
  private async syncInteractions():Promise<void>{
    if(this.syncing||!this.roots.size||!this.connected||this.deliveryController.signal.aborted)return;this.syncing=true;
    let handling:Active|undefined;
    try{
      for(const [key,item] of [...this.interactions])if(!this.live(item)){this.interactions.delete(key);if(item.messageId)await this.send('editMessageReplyMarkup',{message_id:item.messageId,reply_markup:{inline_keyboard:[]}});}else if(item.batch&&item.needsRender)await this.showQuestion(item);
      for(const active of [...this.roots.values()]){
        handling=active;const rootId=active.rootId!;
        if(active.backgroundController.signal.aborted)continue;
        const pending=this.gateway.pending(rootId);void active.presence?.refresh();
        for(const approval of pending.approvals){
          if(active.backgroundController.signal.aborted)break;
          const id=rootId+':a:'+approval.id;if(this.prompted.has(id))continue;
          const item:Interaction={key:nonce(),rootId,approval,index:0,answers:[],selected:[]};
          const description=`Approval needed: ${this.gateway.botName(approval.botId)}\n${approval.tool}\n${approval.description}\nDeny stops this task and its descendants; completed actions are not undone.`;
          if(approval.args.length>2500)await this.upload(`approval-${approval.tool.replace(/[^\w-]/g,'_')}.txt`,Buffer.from(approval.args),active.backgroundController.signal);
          if(!this.live(item))continue;
          const result=await this.send('sendMessage',{text:description+(approval.args?approval.args.length>2500?'\nReview the attached action details before allowing.':'\n\n'+approval.args:''),reply_markup:{inline_keyboard:[[{text:'Allow once',callback_data:`a:${item.key}:yes`},{text:'Deny',callback_data:`a:${item.key}:no`}]]}});item.messageId=result?.message_id;
          this.interactions.set(item.key,item);this.prompted.add(id);
        }
        for(const batch of pending.questions){
          if(active.backgroundController.signal.aborted)break;
          const id=rootId+':q:'+batch.botId+':'+batch.id;if(this.prompted.has(id))continue;
          const item:Interaction={key:nonce(),rootId,batch,index:0,answers:[],selected:[]};
          try{await this.showQuestion(item);this.prompted.add(id);}catch(error){this.interactions.delete(item.key);throw error;}
        }
        active.activity=pending.approvals.length?'Waiting for your approval…':pending.questions.length?'Waiting for your answers…':active.activity;
        active.inputErrorNotified=false;this.releaseRoot(active);
      }
    }catch(error){
      this.status=`Telegram delivery issue: ${safe(error)}`;this.onChange();
      const active=handling;if(active?.rootId&&!active.backgroundController.signal.aborted){
        const pending=this.gateway.pending(active.rootId);
        if(pending.approvals.length||pending.questions.length){
          active.activity='Waiting for your input, but Telegram delivery failed. Retrying; check Chief in PiKins.';
          if(!active.inputErrorNotified){active.inputErrorNotified=true;await this.sendText('Could not deliver an approval or question. I’m retrying; check Chief in PiKins. /status lists detached tasks.').catch(()=>{});}
        }
      }
    }
    finally{this.syncing=false;}
  }
  private async showQuestion(item:Interaction):Promise<void>{
    item.needsRender=true;this.interactions.delete(item.key);item.key=nonce();this.interactions.set(item.key,item);
    const batch=item.batch!,question=batch.questions[item.index];let text:string,buttons:Array<Array<{text:string;callback_data:string}>>;
    if(!question){
      text='Confirm your answers:\n'+batch.questions.map(q=>{const a=item.answers.find(a=>a.questionId===q.id)!;return `${q.label}: ${[...a.values.map(value=>q.options.find(o=>o.value===value)?.label),a.custom].filter(Boolean).join(', ')}`;}).join('\n');
      buttons=[[{text:'Confirm answers',callback_data:`q:${item.key}:confirm`},{text:'Start over',callback_data:`q:${item.key}:reset`}]];
    }else{
      text=`${this.gateway.botName(batch.botId)}: ${item.index+1}/${batch.questions.length}\n${question.prompt}\n\n`+question.options.map((o,index)=>`${index+1}. ${o.label}${o.value===question.recommended?' (recommended)':''}${o.description?': '+o.description:''}`).join('\n');
      if(question.multiple)text+='\nSelect one or more, then tap Done.';
      buttons=question.options.map((o,index)=>[{text:`${item.selected.includes(o.value)?'✓ ':''}${index+1}. ${o.label}`.slice(0,100),callback_data:`q:${item.key}:${index}`}]);
      if(question.allowOther!==false)buttons.push([{text:'Other: type an answer',callback_data:`q:${item.key}:other`}]);
      if(question.multiple)buttons.push([{text:'Done',callback_data:`q:${item.key}:done`}]);
    }
    buttons.push([{text:'Cancel questions',callback_data:`q:${item.key}:cancel`}]);
    if(text.length>3800){await this.sendText(text);text=question?'Choose your answer below.':'Review the answers above, then confirm.';}
    const result=await this.send(item.messageId?'editMessageText':'sendMessage',{...(item.messageId?{message_id:item.messageId}:{}),text,reply_markup:{inline_keyboard:buttons}});if(!item.messageId)item.messageId=result?.message_id;item.needsRender=false;
  }
  private async callback(callback:NonNullable<TelegramUpdate['callback_query']>):Promise<void>{
    if(!this.authorized(callback.from,callback.message?.chat))return;
    await this.api!.call('answerCallbackQuery',{callback_query_id:callback.id}).catch(()=>{});
    const botMatch=/^b:([\w-]+):(\d+|p\d+)$/.exec(callback.data??'');
    if(botMatch){
      const picker=this.picker;if(!picker||picker.key!==botMatch[1]||picker.messageId!==callback.message?.message_id){await this.sendText('That bot picker expired. Use /bot again.');return;}
      if(botMatch[2]!.startsWith('p')){await this.showBotPicker(Number(botMatch[2]!.slice(1)),picker.messageId);return;}
      try{const id=picker.ids[Number(botMatch[2])];if(!id)throw new Error('Use /bot to choose an available bot.');await this.setRecipient(id);this.picker=undefined;await this.send('editMessageText',{message_id:picker.messageId,text:`Now chatting with ${this.recipientName()}. Send a message, or use /sync to refresh recent history.`,reply_markup:{inline_keyboard:[]}});}catch(error){await this.sendText(safe(error));}return;
    }
    const match=/^([aq]):([\w-]+):([\w-]+)$/.exec(callback.data??'');if(!match)return;
    const item=this.interactions.get(match[2]!);
    if(!item||item.messageId!==callback.message?.message_id||!this.live(item)){await this.sendText('This request expired or was already answered.');return;}
    if(item.needsRender)return;
    const action=match[3]!;
    if(match[1]==='a'&&item.approval&&(action==='yes'||action==='no')){
      const accepted=await this.gateway.approve(item.rootId,item.approval.id,action==='yes');this.interactions.delete(item.key);
      await this.send('editMessageText',{message_id:item.messageId,text:accepted?(action==='yes'?'Allowed once.':'Denied.'):'This approval is no longer pending.',reply_markup:{inline_keyboard:[]}});return;
    }
    if(match[1]!=='q'||!item.batch)return;
    const batch=item.batch,question=batch.questions[item.index];
    if(action==='cancel'){this.gateway.cancelQuestion(item.rootId,batch.botId,batch.id);this.interactions.delete(item.key);await this.send('editMessageText',{message_id:item.messageId,text:'Questions cancelled.',reply_markup:{inline_keyboard:[]}});return;}
    if(action==='reset'){item.index=0;item.answers=[];item.selected=[];item.customReplyId=undefined;await this.showQuestion(item);return;}
    if(action==='confirm'&&!question){this.gateway.answer(item.rootId,batch.botId,batch.id,item.answers);this.interactions.delete(item.key);await this.send('editMessageText',{message_id:item.messageId,text:'Answers submitted.',reply_markup:{inline_keyboard:[]}});return;}
    if(!question)return;
    if(action==='other'&&question.allowOther!==false){const result=await this.send('sendMessage',{text:`Reply to this message with your answer for “${question.label}” (up to 2,000 characters).`,reply_markup:{force_reply:true,selective:true}});item.customReplyId=result?.message_id;return;}
    if(action==='done'){if(!question.multiple||!item.selected.length)return;}
    else {const option=question.options[Number(action)];if(!/^\d+$/.test(action)||!option)return;if(question.multiple){item.selected=item.selected.includes(option.value)?item.selected.filter(v=>v!==option.value):[...item.selected,option.value];await this.showQuestion(item);return;}item.selected=[option.value];}
    item.answers.push({questionId:question.id,values:[...item.selected]});item.index++;item.selected=[];item.customReplyId=undefined;await this.showQuestion(item);
  }
}
