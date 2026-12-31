import type { BrowserWindow } from 'electron';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createBot, type Store } from '../storage/store.js';
import type { Engine } from '../agents/engine.js';
import type { AppView } from '../../shared/contracts/ipc.js';
import { HISTORY_PAGE_ENTRIES } from '../../shared/chat/history.js';
import type { HistoryPage, HistoryRequest } from '../chat/history/history-types.js';
const delay=(ms=60)=>new Promise(resolve=>setTimeout(resolve,ms));

export async function historyPagingUiSmoke(engine:Engine,store:Store,win:BrowserWindow,root:string,hooks:{publish:(view:AppView)=>void;action:(name:string,payload:unknown)=>Promise<unknown>}):Promise<{historyPaging:boolean;historyVirtualization:boolean;historyScrollAnchor:boolean;historyScrollRelease:boolean;historyScrollFollow:boolean}> {
  const active=store.data.activeBotId,bot=createBot('Paged history fixture','#8ac76c'),directory=path.join(root,'sessions',bot.id);
  mkdirSync(directory,{recursive:true});bot.sessionFile=path.join(directory,'paged.jsonl');
  const header={type:'session',version:3,id:bot.id,timestamp:new Date(0).toISOString(),cwd:root};
  const entries=Array.from({length:1200},(_,i)=>({type:'message',id:`paged-${i}`,parentId:i?`paged-${i-1}`:null,timestamp:new Date(1700000000000+i).toISOString(),message:i%2?{role:'assistant',content:[{type:'text',text:`Paged reply ${i}.\n\n${'Variable-height history paragraph. '.repeat(i%9+2)}`}],timestamp:1700000000000+i,stopReason:'stop',api:'openai-completions',provider:'openai',model:'offline',usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}}:{role:'user',content:`Paged query ${i}. ${'Earlier query text. '.repeat(i%5)}`,timestamp:1700000000000+i}}));
  writeFileSync(bot.sessionFile,[header,...entries].map(value=>JSON.stringify(value)).join('\n')+'\n');await store.transaction(()=>{store.data.bots.push(bot);});
  const selected=()=>engine.snapshot().views.find(view=>view.bot.id===bot.id)!;
  const wait=async(stage:string,predicate:()=>boolean|Promise<boolean>)=>{for(let i=0;i<60;i++){if(await predicate()){console.log('PIKINS_PAGING_CHECK',stage);return;}await delay();}throw new Error(`History paging UI check failed: ${stage}`);};
  const reader=(engine as unknown as {historyReader:{read:(request:HistoryRequest)=>Promise<HistoryPage>}}).historyReader,read=reader.read.bind(reader);
  const js=(code:string)=>win.webContents.executeJavaScript(code);
  const gentleScroll=async(label:string,view=()=>engine.snapshot())=>{
    await js("document.getElementById('transcript').scrollTop=document.getElementById('transcript').scrollHeight");await delay(100);
    win.show();win.focus();win.webContents.focus();await delay(100);
    const ownedDebugger=!win.webContents.debugger.isAttached();
    if(ownedDebugger)win.webContents.debugger.attach('1.3');
    try {
    const point=await js("(()=>{const r=document.getElementById('transcript').getBoundingClientRect();return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)}})()") as {x:number;y:number};
    console.log('PIKINS_PAGING_CHECK','wheel target',point);
    const input=async(params:Record<string,unknown>)=>{let timer:ReturnType<typeof setTimeout>|undefined;try{return await Promise.race([win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',params),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error(`Chromium input timed out: ${String(params.type)}`)),5000);})]);}finally{clearTimeout(timer);}};
    await js("window.__historyWheelY=null;document.addEventListener('wheel',event=>{window.__historyWheelY=event.deltaY},{once:true,passive:true,capture:true})");
    let gap=0;
    for(let step=0;step<3;step++){
      await input({type:'mouseWheel',...point,deltaX:0,deltaY:-12});console.log('PIKINS_PAGING_CHECK','wheel step',step);await delay(100);
      const actual=await js("(()=>{const t=document.getElementById('transcript');return {gap:t.scrollHeight-t.scrollTop-t.clientHeight,wheel:window.__historyWheelY}})()") as {gap:number;wheel:number|null};
      if(actual.wheel===null||actual.wheel>=0||actual.gap<gap+2||step===0&&actual.gap>=105){console.error('PIKINS_SCROLL_INPUT',point,win.isFocused(),win.webContents.isFocused(),await js(`JSON.stringify({focused:document.hasFocus(),target:document.elementFromPoint(${point.x},${point.y})?.className,rect:document.getElementById('transcript').getBoundingClientRect().toJSON(),viewport:{width:innerWidth,height:innerHeight}})`));throw new Error(`History paging UI check failed: ${label} gentle upward wheel ${JSON.stringify(actual)}`);}
      gap=actual.gap;
    }
    hooks.publish(view());await delay(100);
    if(!await js(`(()=>{const t=document.getElementById('transcript');return Math.abs(t.scrollHeight-t.scrollTop-t.clientHeight-${gap})<3})()`))throw new Error(`History paging UI check failed: ${label} redraw snapped back to bottom`);
    await js("(()=>{const t=document.getElementById('transcript'),top=t.getBoundingClientRect().top,n=[...t.querySelectorAll('[data-timeline-key]')].find(n=>n.getBoundingClientRect().bottom>top&&n.getBoundingClientRect().top<top+t.clientHeight);window.__scrollResizeAnchor=n?.dataset.timelineKey;window.__scrollResizeOffset=n?.getBoundingClientRect().top-top;const marker=document.createElement('div');marker.dataset.scrollResizeFixture='';marker.style.height='24px';[...t.querySelectorAll('.message.assistant .bubble')].at(-1).append(marker)})()");await delay(100);
    if(!await js(`(()=>{const t=document.getElementById('transcript'),n=[...t.querySelectorAll('[data-timeline-key]')].find(n=>n.dataset.timelineKey===window.__scrollResizeAnchor);return !!n&&Math.abs(n.getBoundingClientRect().top-t.getBoundingClientRect().top-window.__scrollResizeOffset)<3&&t.scrollHeight-t.scrollTop-t.clientHeight>=${gap+16}})()`))throw new Error(`History paging UI check failed: ${label} resize snapped back to bottom`);
    await js("document.querySelector('[data-scroll-resize-fixture]').remove()");await delay(100);
    } finally {if(ownedDebugger)win.webContents.debugger.detach();}
  };
  try {
    await engine.activate(bot.id);hooks.publish(engine.snapshot());
    await wait('recent tail',()=>win.webContents.executeJavaScript("document.getElementById('transcript').textContent.includes('Paged reply 1199.')"));
    if(selected().piState!=='snoozed'||selected().messages.length>HISTORY_PAGE_ENTRIES||!selected().history?.hasOlder)throw new Error('Cold history paging woke Pi or loaded the full chat.');
    await wait('bounded visible DOM',()=>win.webContents.executeJavaScript("document.querySelectorAll('#transcript .message').length>0&&document.querySelectorAll('#transcript [data-timeline-key]').length<=80&&document.querySelectorAll('#transcript .message').length<60&&document.querySelector('#transcript .timeline-spacer').getBoundingClientRect().height>0"));
    console.log('PIKINS_PAGING_CHECK','gentle virtual scroll');await gentleScroll('virtualized chat');
    const smallView=()=>{const view=engine.snapshot(),chat=view.views.find(item=>item.bot.id===bot.id)!;chat.messages=chat.messages.slice(-18);chat.history={...chat.history!,generation:`${chat.history!.generation}:small-scroll-fixture`,hasOlder:false,hasNewer:false};return view;};
    hooks.publish(smallView());await delay(120);
    if(!await js("document.querySelectorAll('#transcript [data-timeline-key]').length<=24&&document.getElementById('transcript').scrollHeight-document.getElementById('transcript').clientHeight>120"))throw new Error('Small scroll fixture is not an overflowing nonvirtualized chat.');
    console.log('PIKINS_PAGING_CHECK','gentle short scroll');await gentleScroll('small chat',smallView);
    await js("document.getElementById('transcript').scrollTop=document.getElementById('transcript').scrollHeight");await delay(100);
    const live=smallView();live.views.find(item=>item.bot.id===bot.id)!.draft={id:'scroll-follow-fixture',role:'assistant',text:'New streamed text keeps following at the bottom. '.repeat(18),time:1700000001300,responseState:'streaming'};hooks.publish(live);
    await wait('live tail still follows',()=>js("(()=>{const t=document.getElementById('transcript');return t.textContent.includes('New streamed text keeps following')&&t.scrollHeight-t.scrollTop-t.clientHeight<2})()"));
    hooks.publish(engine.snapshot());await delay(120);
    const first=selected().history!.firstId;
    reader.read=async request=>{const page=await read(request);if(request.direction==='older')await delay(180);return page;};
    await win.webContents.executeJavaScript("document.getElementById('transcript').scrollTop=160");
    await delay(80);
    await win.webContents.executeJavaScript("(()=>{const t=document.getElementById('transcript'),top=t.getBoundingClientRect().top,n=[...t.querySelectorAll('[data-timeline-key]')].find(n=>n.getBoundingClientRect().bottom>top&&n.getBoundingClientRect().top<top+t.clientHeight);window.__pagedAnchor=n?.dataset.timelineKey;window.__pagedOffset=n?.getBoundingClientRect().top-top})()");
    await wait('older page',()=>selected().history!.firstId!==first);
    await wait('prepend scroll anchoring',()=>win.webContents.executeJavaScript("(()=>{const t=document.getElementById('transcript'),n=[...t.querySelectorAll('[data-timeline-key]')].find(n=>n.dataset.timelineKey===window.__pagedAnchor);return !!n&&Math.abs(n.getBoundingClientRect().top-t.getBoundingClientRect().top-window.__pagedOffset)<4})()"));
    if(!selected().history!.hasNewer||selected().messages.length>HISTORY_PAGE_ENTRIES||selected().piState!=='snoozed')throw new Error('Older window is not bounded and independent of Pi.');
    await wait('latest navigation',()=>win.webContents.executeJavaScript("!document.getElementById('chat-latest').classList.contains('hidden')&&!document.getElementById('chat-latest').disabled&&document.querySelectorAll('#transcript [data-timeline-key]').length<=80"));
    await win.webContents.executeJavaScript("document.getElementById('chat-latest').click()");
    await wait('return to tail',()=>win.webContents.executeJavaScript("document.getElementById('transcript').textContent.includes('Paged reply 1199.')&&document.getElementById('chat-latest').classList.contains('hidden')"));
    if(selected().piState!=='snoozed')throw new Error('Latest history navigation woke Pi.');
    return {historyPaging:true,historyVirtualization:true,historyScrollAnchor:true,historyScrollRelease:true,historyScrollFollow:true};
  } finally {
    reader.read=read;await engine.prepareBotDeletion(bot.id);engine.forgetBot(bot.id);
    await store.transaction(()=>{store.data.bots=store.data.bots.filter(item=>item.id!==bot.id);store.data.activeBotId=active;});await engine.activate(active);hooks.publish(engine.snapshot());
  }
}
