import { BrowserWindow, safeStorage, nativeImage } from 'electron';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Engine } from '../../agents/engine.js';
import { Store, createBot } from '../../storage/store.js';
import { attachmentFiles } from '../../../shared/media/chat-files.js';
import { TelegramService } from '../../integrations/telegram/service.js';
import { TelegramStorage } from '../../integrations/telegram/storage.js';
import { TelegramSyncStorage } from '../../integrations/telegram/sync-queue.js';
import { DOCFOO_ID } from '../../../shared/docfoo/docfoo.js';
import { engineGateway } from '../../integrations/telegram/engine-gateway.js';
import { PEER_RESULT } from '../../agents/collaboration.js';
import { DELIVERY_CONTEXT, DELIVERY_NOTES } from '../../../shared/chat/delivery-context.js';
import type { TelegramApi, TelegramMessage, TelegramUpdate } from '../../integrations/telegram/api.js';

const fixtureToken='123456789:'+ 'f'.repeat(35);
export function telegramSmokeFixture(root:string,engine:Engine,store:Store){
  let id=10;const sent=new Map<number,Record<string,unknown>>(),actions:Record<string,unknown>[]=[];
  const uploads:Array<{name:string;bytes:Buffer;kind:string;caption?:string}>=[];
  const api:TelegramApi={
    async call<T>(method:string,payload:Record<string,unknown>={},signal?:AbortSignal):Promise<T>{
      if(method==='sendChatAction'){actions.push(payload);return true as T;}
      if(method==='getMe')return {id:91,is_bot:true,username:'PiKinsSmokeBot',first_name:'Chief'} as T;
      if(method==='getWebhookInfo')return {url:''} as T;
      if(method==='getUpdates'){await new Promise<void>(resolve=>{const timer=setTimeout(resolve,50);signal?.addEventListener('abort',()=>{clearTimeout(timer);resolve();},{once:true});});return [] as T;}
      if(method==='sendMessage'){const message={...payload,message_id:++id,chat:{id:42,type:'private'},date:Date.now()/1000};sent.set(id,message);return message as T;}
      if(method==='editMessageText'||method==='editMessageReplyMarkup'){const key=payload.message_id as number,result={...sent.get(key),...payload};sent.set(key,result);return result as T;}
      return true as T;
    },
    async download(){return Buffer.from('Task-specific attachment contents.');},
    async upload(_chat,name,bytes,_signal,options){
      uploads.push({name,bytes,kind:options?.kind??'document',caption:options?.caption});
      sent.set(++id,{message_id:id,caption:options?.caption,...(options?.kind==='photo'?{photo:true}:{document:true})});
    },
  };
  const encryption={available:()=>safeStorage.isEncryptionAvailable(),encrypt:(value:string)=>safeStorage.encryptString(value),decrypt:(bytes:Buffer)=>safeStorage.decryptString(bytes)};
  const storage=new TelegramStorage(root,encryption);
  return {service:new TelegramService(storage,engineGateway(engine,store),()=>api,Date.now,0,1000,new TelegramSyncStorage(root,encryption)),sent,actions,uploads};
}
export async function telegramUiSmoke(engine:Engine,store:Store,win:BrowserWindow,root:string,fixture:ReturnType<typeof telegramSmokeFixture>):Promise<Record<string,boolean>> {
  const js=<T=unknown>(code:string)=>win.webContents.executeJavaScript(code) as Promise<T>;
  const wait=async(label:string,fn:()=>Promise<boolean>|boolean)=>{for(let i=0;i<300;i++){if(await fn())return;await new Promise(resolve=>setTimeout(resolve,20));}throw new Error('Telegram smoke timed out: '+label);};
  const service=fixture.service;let update=0;
  const incoming=(text:string|undefined,extra:Partial<TelegramMessage>={}):TelegramUpdate=>({update_id:update++,message:{message_id:++update,date:Date.now()/1000,from:{id:42,first_name:'Smoke owner'},chat:{id:42,type:'private'},text,...extra}});
  const press=async(card:Record<string,unknown>,label:string)=>{
    const markup=card.reply_markup as {inline_keyboard:Array<Array<{text:string;callback_data:string}>>},button=markup.inline_keyboard.flat().find(button=>button.text===label);
    if(!button)throw new Error('Missing Telegram button: '+label);
    await service.handleUpdate({update_id:update++,callback_query:{id:'smoke-'+update,from:{id:42,first_name:'Smoke owner'},message:{message_id:card.message_id as number,date:Date.now()/1000,chat:{id:42,type:'private'}},data:button.callback_data}});
  };
  await js("document.getElementById('settings').click()");
  await wait('connection card',()=>js<boolean>("document.getElementById('telegram-token')?.type==='password'"));
  if(!await js<boolean>("[...document.querySelectorAll('.settings-pane>section')].every(section=>section.querySelector(':scope>.settings-disclosure')&&!section.querySelector(':scope>.settings-disclosure').open)"))throw new Error('General sections are not collapsed by default.');
  const originalAppearance={...store.data.appearance};
  const shot=async(name:string)=>{try{await new Promise(resolve=>setTimeout(resolve,100));let image;try{image=await win.capturePage();}catch{image=await win.webContents.capturePage();}if(!image.isEmpty()){const file=path.join(root,name+'.png');writeFileSync(file,image.toPNG());console.log('PIKINS_TELEGRAM_SHOT',file);}}catch{}};
  for(const theme of ['dark','light'] as const){
    await js(`window.pikins.action('settings:appearance',${JSON.stringify({...originalAppearance,theme})})`);
    await wait('settings theme',()=>js<boolean>(`document.documentElement.dataset.theme==='${theme}'`));
    if(!await js<boolean>("(()=>{const mark=document.querySelector('#settings .pikins-wordmark'),k=mark.querySelector('.pikins-k');return getComputedStyle(k).backgroundColor===getComputedStyle(mark).color&&!document.querySelector('.telegram-settings select,#telegram-recipient,#telegram-sync')})()"))throw new Error('Wordmark contrast or removed Telegram desktop controls regressed.');
    const spaced=await js<boolean>(`(()=>{const panes=[...document.querySelectorAll('.settings-dialog .settings-pane,.settings-dialog .providers-pane')];return panes.length===2&&panes.every(pane=>parseFloat(getComputedStyle(pane).rowGap)>=12&&[...pane.querySelectorAll(':scope > section')].every(section=>section.classList.contains('settings-collapsible')?!!section.querySelector('.settings-disclosure>summary>h3')&&parseFloat(getComputedStyle(section.querySelector('.settings-section-content')).rowGap)>=16:parseFloat(getComputedStyle(section).rowGap)>=16&&parseFloat(getComputedStyle(section).paddingTop)>=16)&&[...pane.children].every(element=>element.tagName==='SECTION'||element.classList.contains('panel-search')))&&document.querySelectorAll('.settings-pane>section').length>=9&&getComputedStyle(document.querySelector('.telegram-settings [hidden]')).display==='none'})()`);
    if(!spaced){
      console.error('Telegram settings layout',await js(`JSON.stringify({panes:[...document.querySelectorAll('.settings-dialog .settings-pane,.settings-dialog .providers-pane')].map(pane=>({class: pane.className,gap:getComputedStyle(pane).rowGap,children:[...pane.children].map(section=>({tag:section.tagName,class:section.className,gap:getComputedStyle(section).rowGap,padding:getComputedStyle(section).paddingTop}))})),hidden:getComputedStyle(document.querySelector('.telegram-settings [hidden]')).display})`));
      await shot('telegram-settings-failure');throw new Error('Settings spacing/card or hidden pairing regression.');
    }
    await js("document.querySelector('.settings-dialog .dialog-body').scrollTop=0");await shot('settings-spaced-'+theme);
    await js("document.querySelector('.telegram-settings>.settings-disclosure>summary').click();document.querySelector('.telegram-setup').scrollIntoView({block:'center'});true");
    if(!await js<boolean>("(()=>{const section=document.querySelector('.telegram-settings'),steps=section.querySelector('ol').getBoundingClientRect(),label=section.querySelector('.telegram-token-field>span').getBoundingClientRect(),input=document.getElementById('telegram-token').getBoundingClientRect(),button=document.getElementById('telegram-connect').getBoundingClientRect();return label.top-steps.bottom>=19&&input.top-label.bottom>=9&&button.top-input.bottom>=19&&Math.abs(label.left-input.left)<1&&Math.abs(button.left-input.left)<1&&input.height>=44})()"))throw new Error('Telegram token label, input and button spacing regressed.');
    await shot('telegram-token-'+theme);await js("document.querySelector('.telegram-settings>.settings-disclosure>summary').click();true");
    await js("document.getElementById('providers-tab').click()");await wait('provider rows',()=>js<boolean>("!!document.querySelector('.providers .provider-row')"));
    if(!await js<boolean>(`(()=>{const pane=document.querySelector('.providers-pane'),rows=[...pane.querySelectorAll('.provider-row')];return pane.querySelectorAll(':scope > section').length>=1&&pane.querySelectorAll('.providers').length===1&&rows.length>0&&rows.every(row=>parseFloat(getComputedStyle(row).gap)>=12)&&[...pane.querySelectorAll('.form-hint,.hint')].every(hint=>parseFloat(getComputedStyle(hint).lineHeight)>=20)})()`))throw new Error('Providers spacing regression.');
    await shot('providers-spaced-'+theme);await js("document.getElementById('settings-tab').click()");
  }
  await js(`window.pikins.action('settings:appearance',${JSON.stringify(originalAppearance)})`);
  await js("document.querySelector('.telegram-settings>.settings-disclosure>summary').click();true");
  await js(`document.getElementById('telegram-token').value=${JSON.stringify(fixtureToken)};document.getElementById('telegram-token').dispatchEvent(new Event('input'));document.getElementById('telegram-connect').click()`);
  await wait('rendered QR',()=>js<boolean>("document.getElementById('telegram-qr')?.naturalWidth>0&&!document.getElementById('telegram-qr').hidden"));
  const qr=service.state().pairing!.url!,code=new URL(qr).searchParams.get('start');
  if(qr.includes(fixtureToken))throw new Error('QR exposed the bot token.');
  await service.handleUpdate(incoming('/start '+code));
  await wait('owner confirmation',()=>js<boolean>("!document.getElementById('telegram-confirm').hidden&&document.querySelector('.telegram-settings').textContent.includes('Smoke owner')"));
  await js("document.getElementById('telegram-confirm').click()");
  await wait('paired owner',()=>!!service.state().owner);
  if(readFileSync(path.join(root,'telegram','connection.dpapi')).includes(Buffer.from(fixtureToken)))throw new Error('Token stored in plaintext.');
  if(await js<boolean>(`document.body.textContent.includes(${JSON.stringify(fixtureToken)})`))throw new Error('UI exposed saved token.');
  const chief=store.data.bots.find(bot=>bot.role==='chief')!,writer=createBot('Telegram Writer');store.data.bots.push(writer);await store.save();
  const chiefHost=await engine.getHost(chief.id),writerHost=await engine.getHost(writer.id),originalPrompt=chiefHost.session.prompt,originalChiefReport=chiefHost.session.sendCustomMessage,originalPeer=writerHost.session.sendCustomMessage,originalDocfooQuery=engine.docfoo.query;
  let releaseChief=()=>{},releaseDocfoo=()=>{},releaseStream=()=>{},docfooSignal:AbortSignal|undefined;
  const streamGate=new Promise<void>(resolve=>{releaseStream=resolve;});
  const chiefGate=new Promise<void>(resolve=>{releaseChief=resolve;});
  const assistant=(text:string)=>({role:'assistant' as const,content:[{type:'text' as const,text}],api:'openai-completions' as const,provider:'openai',model:'fixture',usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}},stopReason:'stop' as const,timestamp:Date.now()});
  let transferred=false,approved=false,answered=false,chiefBlocked=false;
  writerHost.session.sendCustomMessage=async(message,options)=>{
    if(message.customType===DELIVERY_CONTEXT)return originalPeer.call(writerHost.session,message,options);
    await originalPeer.call(writerHost.session,message,{triggerTurn:false});
    const refs=engine.filesForBot(writer.id);transferred=refs.length===1&&engine.files.read(writer.id,refs[0]!).toString()==='Task-specific attachment contents.';
    const current=engine.collaboration.current(writer.id)!;
    approved=await engine.approvals.request(writer.id,'write_file','Write the delegated report',current.controller.signal);
    const batch=await engine.qna.request(writer.id,'smoke-question',[{id:'style',label:'Style',prompt:'Choose a report style',options:[{value:'short',label:'Brief'},{value:'long',label:'Detailed'}],allowOther:false}],current.controller.signal,{rootId:current.root.id,taskId:current.id});
    answered=batch.status==='answered'&&batch.answers?.[0]?.values[0]==='short';
    const response=assistant('Delegated report complete.');writerHost.session.sessionManager.appendMessage(response);writerHost.session.agent.state.messages.push(response);
  };
  chiefHost.session.prompt=async(text)=>{
    if(text==='Offline Chief desktop blocker'){chiefBlocked=true;await chiefGate;return;}
    const user={role:'user' as const,content:text,timestamp:Date.now()};chiefHost.session.sessionManager.appendMessage(user);chiefHost.session.agent.state.messages.push(user);
    const emit=Reflect.get(chiefHost.session,'_emit') as (event:unknown)=>void;emit.call(chiefHost.session,{type:'message_end',message:user});
    if(text==='Desktop mirror fixture'){
      const response=assistant('Desktop mirror answer.');chiefHost.session.sessionManager.appendMessage(response);chiefHost.session.agent.state.messages.push(response);emit.call(chiefHost.session,{type:'message_end',message:response});return;
    }
    if(text==='Waterfall streaming fixture'){
      const response=assistant('Live Telegram answer '),emit=Reflect.get(chiefHost.session,'_emit') as (event:unknown)=>void;
      emit.call(chiefHost.session,{type:'message_start',message:{...response,stopReason:'pending'}});
      await streamGate;response.content=[{type:'text',text:'Live Telegram answer **finished**.'}];
      chiefHost.session.sessionManager.appendMessage(response);chiefHost.session.agent.state.messages.push(response);
      emit.call(chiefHost.session,{type:'message_end',message:response});return;
    }
    const files=attachmentFiles(text);if(files.length!==1)throw new Error('Telegram file reference was lost.');
    const ask=chiefHost.session.agent.state.tools.find(tool=>tool.name==='ask_bot')!;
    const task=engine.collaboration.current(chief.id)!;
    await ask.execute('smoke-delegate',{recipient:writer.id,question:'Read this file and write a report',attachments:[files[0]!.id]},task.controller.signal,()=>{});
    const response=assistant('Chief dispatched the report and is ready for another request.');chiefHost.session.sessionManager.appendMessage(response);chiefHost.session.agent.state.messages.push(response);
  };
  chiefHost.session.sendCustomMessage=async(message,options)=>{
    if(message.customType!==PEER_RESULT)return originalChiefReport.call(chiefHost.session,message,options);
    await originalChiefReport.call(chiefHost.session,message,{triggerTurn:false});
    const response=assistant('Chief received the delegated report.');chiefHost.session.sessionManager.appendMessage(response);chiefHost.session.agent.state.messages.push(response);
  };
  try{
    await js("document.querySelector('#modal .dialog-header button').click()");
    await js(`window.pikins.action('activate',{botId:${JSON.stringify(chief.id)}})`);
    await service.handleUpdate(incoming('Waterfall streaming fixture'));
    await wait('Chief text arrives before completion',()=>[...fixture.sent.values()].some(message=>message.text==='Live Telegram answer '));
    const live=[...fixture.sent.values()].find(message=>message.text==='Live Telegram answer ')!,liveId=live.message_id as number;
    if(!service.busy)throw new Error('Chief text was not delivered while running.');
    await wait('desktop mirrors the same in-flight Chief answer',()=>js<boolean>("!!document.querySelector('.message.assistant .bubble[aria-busy=true]')&&document.querySelector('.message.assistant').textContent.length>0"));
    releaseStream();await wait('Chief stream finalized',()=>!service.busy);
    if(fixture.sent.get(liveId)?.text!=='Live Telegram answer finished.'||!(fixture.sent.get(liveId)!.entities as Array<{type:string}>).some(entity=>entity.type==='bold'))throw new Error('Chief live reply was not reconciled in place.');
    if([...fixture.sent.values()].filter(message=>String(message.text??'').startsWith('Live Telegram answer')).length!==1)throw new Error('Chief stream duplicated its final reply.');
    await engine.run(chief.id,'Desktop mirror fixture');
    await wait('desktop messages mirrored to Telegram',()=>[...fixture.sent.values()].some(message=>message.text==='You · Chief\n\nDesktop mirror fixture')&&[...fixture.sent.values()].some(message=>message.text==='Chief\n\nDesktop mirror answer.'));
    await wait('desktop mirror delivery completes',()=>!service.busy);
    await wait('app delivery boundary visible',()=>js<boolean>("[...document.querySelectorAll('.delivery-event summary')].at(-1)?.textContent==='Delivery · PiKins app'"));
    const events=()=>chiefHost.session.sessionManager.getBranch().flatMap(entry=>entry.type==='custom_message'&&entry.customType===DELIVERY_CONTEXT?[entry]:[]);
    if(JSON.stringify(events().map(entry=>(entry.details as {source:string}).source))!==JSON.stringify(['telegram','app']))throw new Error('Delivery boundaries must follow actual request sources.');
    await js("[...document.querySelectorAll('.delivery-event')].at(-1).open=true;true");
    if(!await js<boolean>(`[...document.querySelectorAll('.delivery-event p')].at(-1)?.textContent===${JSON.stringify(DELIVERY_NOTES.app)}`))throw new Error('The exact app-authored delivery instructions must be inspectable.');
    await shot('delivery-context-switch');
    await js("[...document.querySelectorAll('.delivery-event')].at(-1).open=false;true");
    await service.syncHistory();await wait('history sync completes',()=>!service.busy);
    if([...fixture.sent.values()].filter(message=>String(message.text??'').includes('Desktop mirror answer.')).length!==1)throw new Error('History sync duplicated a mirrored desktop answer.');
    await js("document.getElementById('settings').click()");
    await wait('settings reopened after streaming',()=>js<boolean>("!!document.getElementById('telegram-pause')"));
    await service.handleUpdate(incoming(undefined,{caption:'Telegram attachment fixture',document:{file_id:'fixture',file_name:'source.txt',file_size:34}}));
    const find=(prefix:string)=>[...fixture.sent.values()].find(message=>typeof message.text==='string'&&message.text.startsWith(prefix));
    await wait('immediate acknowledgement',()=>!!find('Chief dispatched'));
    if(approved||answered||engine.isBusy(chief.id)||!service.busy)throw new Error('Chief did not detach the Telegram task.');
    await js("document.querySelector('#modal .dialog-header button').click()");
    await js(`window.pikins.action('activate',{botId:${JSON.stringify(chief.id)}})`);
    await wait('approval mirrored in Chief',()=>js<boolean>(`document.querySelector('#approvals .approval-heading')?.textContent.includes(${JSON.stringify(writer.name)})`));
    await wait('delegated approval',()=>!!find('Approval needed'));await press(find('Approval needed')!,'Allow once');
    await wait('delegated clarification',()=>!!find('Telegram Writer:'));let question=find('Telegram Writer:')!;await press(question,'1. Brief');
    question=fixture.sent.get(question.message_id as number)!;await press(question,'Confirm answers');
    await wait('completed task',()=>!service.busy);
    if(!transferred||!approved||!answered||!find('Chief received'))throw new Error('Telegram-to-Engine task bridge failed.');
    if(JSON.stringify(events().map(entry=>(entry.details as {source:string}).source))!==JSON.stringify(['telegram','app','telegram']))throw new Error('Same-channel delegated results must not duplicate delivery events.');
    if([...fixture.sent.values()].some(message=>String(message.text??'').includes('[App event:')))throw new Error('App delivery events must not be mirrored as human Telegram messages.');
    if(!fixture.actions.some(action=>action.action==='typing')||find('Received.')||find('Completed.')||find('Waiting for'))throw new Error('Telegram native activity/quiet-chat regression.');
    const unrelated=engine.collaboration.task(chief.id);if(unrelated.controller.signal.aborted)throw new Error('Unexpected unrelated task cancellation.');engine.collaboration.finish(unrelated);
    const library=store.data.docfoo!.library!;if(!library.startsWith(root))throw new Error('Telegram smoke must have an isolated DocFoo library.');
    mkdirSync(path.join(library,'resources','paper','assets'),{recursive:true});
    const figure=nativeImage.createFromBitmap(Buffer.alloc(128*64*4,240),{width:128,height:64}).toPNG();writeFileSync(path.join(library,'resources','paper','assets','f.png'),figure);
    const desktop=engine.run(chief.id,'Offline Chief desktop blocker');void desktop.catch(()=>{});
    await wait('Chief desktop blocker',()=>chiefBlocked&&engine.isBusy(chief.id));
    const chiefLeaf=chiefHost.session.sessionManager.getLeafId(),handoffs=store.data.handoffs.length,queries:string[]=[];
    engine.docfoo.query=async(text,signal,fromId,exchangeId,completed,response,input)=>{
      if(!signal||fromId||exchangeId)throw new Error('DocFoo shortcut gained a caller or lost cancellation.');
      signal.throwIfAborted();docfooSignal=signal;queries.push(text);const queryId='telegram-query-'+queries.length,createdAt=Date.now();
      queueMicrotask(()=>{input?.({id:`${queryId}:question`,role:'user',text,time:createdAt});response?.({id:queryId,text:'**Main diagram**',state:'streaming',time:createdAt});});
      return new Promise<string>((resolve,reject)=>{
        const abort=()=>reject(new Error('DocFoo request stopped.'));signal.addEventListener('abort',abort,{once:true});
        releaseDocfoo=()=>{
          signal.removeEventListener('abort',abort);if(signal.aborted)return;
          const answer='**Main diagram**\n\n![Methodology](paper/assets/f.png)\n\nIt uses $QK^{\\mathsf T}$.\n\n![Repeated](paper/assets/f.png)';
          void store.transaction(() => {store.data.docfoo!.queries.push({id:queryId,query:text,library,scope:'paper',createdAt,completedAt:Date.now(),status:'done',result:{answer,citations:[],figures:[{path:'paper/assets/f.png'}],model:'offline'}});}).then(() => {
            response?.({id:queryId,text:answer,state:'done',time:createdAt});completed?.(queryId);resolve(answer);
          },reject);
        };
      });
    };
    await service.handleUpdate(incoming('/bot docfoo'));
    if(service.state().recipient!==DOCFOO_ID||store.data.activeBotId!==DOCFOO_ID)throw new Error('Telegram selection did not reach the desktop.');
    const before=fixture.sent.size;
    await service.handleUpdate(incoming('Why attention?'));await wait('direct DocFoo query',()=>queries.length===1);
    await wait('direct DocFoo text before completion',()=>fixture.sent.size===before+1);
    if(queries[0]!=='Why attention?'||![...fixture.sent.values()].slice(before).some(message=>message.text==='**Main diagram**')||!engine.isBusy(chief.id))throw new Error('DocFoo shortcut lost its live answer or touched Chief.');
    releaseDocfoo();await wait('rich direct DocFoo delivery',()=>!service.busy);
    const replies=[...fixture.sent.values()].slice(before),entities=replies[0]?.entities as Array<{type:string}>|undefined;
    if(replies.length!==2||!String(replies[0]!.text).startsWith('Main diagram')||!String(replies[0]!.text).includes('[Figure 1]')||entities?.[0]?.type!=='bold'||!replies[1]!.photo||store.data.handoffs.length!==handoffs||chiefHost.session.sessionManager.getLeafId()!==chiefLeaf){console.error('DocFoo smoke delivery',JSON.stringify({replies,handoffs:store.data.handoffs.length,expectedHandoffs:handoffs,leaf:chiefHost.session.sessionManager.getLeafId(),expectedLeaf:chiefLeaf}));throw new Error('DocFoo result lost formatting/photos, went through Chief, or generated a follow-up.');}
    const photo=fixture.uploads.find(upload=>upload.kind==='photo');if(!photo||!photo.bytes.equals(figure)||photo.caption!=='Figure 1 · Methodology'||fixture.uploads.filter(upload=>upload.kind==='photo').length!==1)throw new Error('DocFoo figure bytes, order or deduplication were lost.');
    if(!fixture.actions.some(action=>action.action==='upload_photo'))throw new Error('Native photo-upload status was not sent.');
    await service.handleUpdate(incoming('Stop this query'));await wait('cancellable direct DocFoo query',()=>queries.length===2);
    await service.handleUpdate(incoming('/stop'));await wait('DocFoo foreground stopped',()=>!service.busy);
    if(!docfooSignal?.aborted||!engine.isBusy(chief.id)||store.data.handoffs.length!==handoffs)throw new Error('DocFoo Stop cancelled unrelated desktop work or created a handoff.');
    releaseChief();await desktop;
    await service.handleUpdate(incoming('/bot docfoo'));
    if(service.state().recipient!==DOCFOO_ID||store.data.activeBotId!==DOCFOO_ID)throw new Error('Telegram bot selection did not reach the desktop.');
    await service.handleUpdate(incoming('Selected collection query'));await wait('selected DocFoo with ordinary text',()=>queries.length===3);releaseDocfoo();await wait('selected DocFoo completed',()=>!service.busy);
    if(queries[2]!=='Selected collection query')throw new Error('Selected DocFoo did not receive the ordinary question.');
  }finally{releaseChief();releaseDocfoo();releaseStream();await service.stopTask();engine.docfoo.query=originalDocfooQuery;chiefHost.session.prompt=originalPrompt;chiefHost.session.sendCustomMessage=originalChiefReport;writerHost.session.sendCustomMessage=originalPeer;}
  await js("document.getElementById('settings').click()");await wait('Telegram settings reopened',()=>js<boolean>("!!document.getElementById('telegram-pause')"));
  await wait('passive desktop active-bot status',()=>js<boolean>("document.querySelector('.telegram-settings').textContent.includes('Active bot: DocFoo')&&!document.querySelector('#telegram-recipient,#telegram-sync')"));
  await js("document.querySelector('.telegram-settings>.settings-disclosure').open=true;document.querySelector('.telegram-settings').scrollIntoView({block:'center'})");await new Promise(resolve=>setTimeout(resolve,150));await shot('telegram-connected');
  if(readFileSync(path.join(root,'telegram','sync.dpapi')).includes(Buffer.from('Desktop mirror fixture')))throw new Error('Sync metadata stored in plaintext.');
  await js("document.getElementById('telegram-pause').click()");await wait('paused',()=>!service.state().enabled);
  const before=store.data.handoffs.length;await service.handleUpdate(incoming('must not run'));if(store.data.handoffs.length!==before)throw new Error('Paused ingress ran a task.');
  return {telegram:true,deliveryBoundaries:true,desktopMirror:true,historySyncDedup:true,botSelection:true,docfooWithoutTrigger:true,encryptedSync:true,chiefStreaming:true,docfooStreaming:true,detachedAcknowledgement:true,automaticFollowup:true,mirroredChiefApproval:true,qr:true,encryptedToken:true,ownerPairing:true,attachmentDelegation:transferred,delegatedApproval:approved,delegatedQna:answered,directDocfoo:true,docfooCancellation:true,markdown:true,docfooPhotos:true,nativeActivity:true,quietChat:true,settingsSpacing:true,providersSpacing:true,themeNeutralWordmark:true,telegramOnlyControls:true};
}
