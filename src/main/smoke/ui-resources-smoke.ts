import { createServer } from "node:http";
import { session as chromium } from "electron";
import type { BrowserWindow } from "electron";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import type { AppView } from "../../shared/contracts/ipc.js";
import type { Engine } from "../agents/engine.js";
import { createBot, type Store } from "../storage/store.js";

type Assistant = Extract<Parameters<AgentSession["sessionManager"]["appendMessage"]>[0], {role:"assistant"}>;
const delay=()=>new Promise(resolve=>setTimeout(resolve,100));
const answer=(text:string):Assistant=>({role:"assistant",content:[{type:"text",text}],timestamp:Date.now(),stopReason:"stop",api:"openai-completions",provider:"openai",model:"gpt-4o-mini",usage:{input:100,output:10,cacheRead:0,cacheWrite:0,totalTokens:110,cost:{input:.001,output:0,cacheRead:0,cacheWrite:0,total:.001}}});

export async function resourcesUiSmoke(engine:Engine,store:Store,win:BrowserWindow,hooks:{publish:(view:AppView)=>void;action:(name:string,payload:unknown)=>Promise<unknown>;shot:(name:string)=>Promise<void>}) {
  const activeId=store.data.activeBotId,settings=store.data.resources, notebook=createBot('Resource notebook','#72ad98'),peer=createBot('Resource peer','#a790ce'),other=createBot('Other browser','#c1a174');
  const fixtures=[notebook,peer,other];for(const bot of fixtures){bot.modelKey='openai/gpt-4o-mini';store.data.bots.push(bot);}store.data.resources={piSleepMinutes:1,browserIdleMinutes:10};await store.save();
  let releasePage=()=>{},beganPage=()=>{};
  const pageGate=new Promise<void>(resolve=>{releasePage=resolve;}),pageStarted=new Promise<void>(resolve=>{beganPage=resolve;});
  const server=createServer((request,response)=>{const send=()=>{response.writeHead(200,{'Content-Type':'text/html','Set-Cookie':'resource-test=kept; Path=/'});response.end('<title>Resource test</title><body>A lightweight page.</body>');};if(request.url==='/launch-preview'){beganPage();void pageGate.then(send);}else send();});
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const port=(server.address() as {port:number}).port,url=`http://127.0.0.1:${port}/`;
  type Host=Awaited<ReturnType<Engine['getHost']>>;
  const internals=engine as unknown as {createHost:(id:string)=>Promise<Host>},nativeCreate=internals.createHost;
  const runtime=engine.getRuntime()!;await runtime.setRuntimeApiKey('openai','offline-resource-fixture');await engine.refreshModels(false,false,['openai']);const model=runtime.getModel('openai','gpt-4o-mini')!;
  let loads=0;
  internals.createHost=async id=>{
    const host=await nativeCreate.call(engine,id);if(!fixtures.some(bot=>bot.id===id))return host;loads++;await host.session.setModel(model);
    host.session.agent.streamFunction=async current=>{
      const messages=host.session.messages,index=messages.map(message=>message.role==='user').lastIndexOf(true),user=messages[index];
      const text=user&&'content' in user?typeof user.content==='string'?user.content:user.content.filter(part=>part.type==='text').map(part=>'text' in part?part.text:'').join(''):'';
      const results=messages.slice(index).filter(message=>message.role==='toolResult'&&message.toolName==='ask_bot').length;
      const navigating=['Launch browser fixture','Navigate existing browser fixture','Launch background browser fixture'].includes(text)&&!messages.slice(index).some(message=>message.role==='toolResult'&&message.toolName==='navigate');
      const chosen=navigating?{...answer(''),stopReason:'toolUse' as const,content:[{type:'toolCall' as const,id:`navigation-${crypto.randomUUID()}`,name:'navigate',arguments:{url:text==='Launch browser fixture'?`${url}launch-preview`:url}}]}:id===peer.id&&text==='Ask the sleeping notebook'&&!results?{...answer(''),stopReason:'toolUse' as const,content:[{type:'toolCall' as const,id:'resource-peer-call',name:'ask_bot',arguments:{recipient:`@${notebook.handle}`,question:'Use your saved notebook.'}}]}:answer('Durable notebook reply.');
      const message={...chosen,api:current.api,provider:current.provider,model:current.id};
      return {async *[Symbol.asyncIterator](){yield {type:'done',reason:message.stopReason,message};},async result(){return message;}} as unknown as Awaited<ReturnType<AgentSession['agent']['streamFunction']>>;
    };return host;
  };
  const emit=async()=>{await engine.ensureHistory(store.data.activeBotId);hooks.publish(engine.snapshot());await delay();};
  const view=(id=notebook.id)=>engine.snapshot().views.find(item=>item.bot.id===id)!;
  const check=async(name:string,script:string)=>{if(!await win.webContents.executeJavaScript(script))throw new Error(`Resource UI check failed: ${name}`);};
  const wait=async(name:string,predicate:()=>boolean)=>{for(let i=0;i<50;i++){if(predicate())return;await delay();}throw new Error(`Resource lifecycle check failed: ${name}`);};
  const row=`document.querySelector('.bot-name[data-name="${notebook.name}"]').closest('.bot-row')`;
  let navigationWork:Promise<string>|undefined;
  try {
    await engine.activate(notebook.id);await emit();if(loads||view().piState!=='snoozed')throw new Error('Cold selection loaded Pi.');
    await engine.run(notebook.id,'Remember this notebook.');const first=await engine.getHost(notebook.id),file=notebook.sessionFile;
    const before=JSON.stringify(view().usage);const browser=engine.browser(notebook.id),otherBrowser=engine.browser(other.id);browser.createTab(url);otherBrowser.createTab(url);
    await wait('pages load',()=>browser.getTabs()[0]?.title==='Resource test'&&otherBrowser.getTabs()[0]?.title==='Resource test');
    await emit();await check('live badge and SVG globe',`${row}.querySelector('.pi-presence[data-state=live] svg')&&${row}.querySelector('.bot-name .globe svg')`);
    await check('globe alignment and gentle pulse',`(()=>{const globe=${row}.querySelector('.globe'),style=getComputedStyle(globe.querySelector('svg'));return new DOMMatrix(getComputedStyle(globe).transform).m42===-3&&(matchMedia('(prefers-reduced-motion: reduce)').matches?style.animationName==='none':style.animationName==='globe-pulse'&&style.animationDuration==='2.6s'&&style.animationIterationCount==='infinite')})()`);
    first.usedAt=Date.now()-60_001;engine.sweep();await wait('Pi sleeps',()=>view().piState==='snoozed'&&!engine.isBusy(notebook.id));await emit();
    if(JSON.stringify(view().usage)!==before||notebook.sessionFile!==file||!view().messages.some(message=>message.text.includes('Durable notebook')))throw new Error('Sleep lost transcript, usage or session identity.');
    await check('snoozed agent retains independent browser globe',`${row}.querySelector('.pi-presence[data-state=snoozed] svg')&&${row}.querySelector('.globe svg')`);
    const count=loads;await engine.activate(peer.id);await engine.activate(notebook.id);await emit();if(loads!==count)throw new Error('Reading cold history woke an agent.');
    await engine.run(peer.id,'Ask the sleeping notebook');if(view().piState!=='live'||notebook.sessionFile!==file||!view().messages.some(message=>message.text.includes('Remember this notebook.')))throw new Error('Peer wake lost saved context.');
    const host=await engine.getHost(notebook.id);
    const approval=engine.approvals.request(notebook.id,'click','Resource protection test');await store.flush();host.usedAt=Date.now()-60_001;engine.sweep();if(view().piState!=='live')throw new Error('Approval waiter was unloaded.');
    try{await hooks.action('browser:close',{botId:notebook.id});throw new Error('Busy browser close succeeded.');}catch(error){if(!(error instanceof Error)||!error.message.includes('wait for it to finish'))throw error;}
    await emit();await check('manual close disabled during a decision',"document.getElementById('close-browser').disabled");
    const approvalId=store.data.approvals.find(item=>item.botId===notebook.id&&item.status==='pending')!.id;await engine.approvals.respond(approvalId,false);await approval;
    const qna=engine.qna.request(notebook.id,'resource-qna',[{id:'choice',label:'Choice',prompt:'Choose',options:[{value:'a',label:'A'},{value:'b',label:'B'}]}]);host.usedAt=Date.now()-60_001;engine.sweep();if(view().piState!=='live')throw new Error('Q&A waiter was unloaded.');engine.qna.cancel(notebook.id,'resource-qna');await qna;
    let release=()=>{},began=()=>{};const gate=new Promise<void>(resolve=>{release=resolve;}),started=new Promise<void>(resolve=>{began=resolve;});const nativePrompt=host.session.prompt;
    host.session.prompt=async(...args)=>{began();await gate;return nativePrompt.apply(host.session,args);};
    try{const work=engine.run(notebook.id,'Running fixture'),queued=engine.run(notebook.id,'Queued fixture');await started;host.usedAt=Date.now()-60_001;engine.sweep();if(view().piState!=='live')throw new Error('Queued/running work was unloaded.');release();await Promise.all([work,queued]);}finally{release();host.session.prompt=nativePrompt;}
    host.usedAt=Date.now()-60_001;engine.sweep();await wait('second sleep',()=>!engine.isBusy(notebook.id)&&view().piState==='snoozed');
    await emit();await win.webContents.executeJavaScript("if(document.getElementById('sidepanel').classList.contains('hidden'))document.getElementById('toggle-panel').click()");await delay();
    await hooks.shot('resource-presence-browser');
    await win.webContents.executeJavaScript("document.getElementById('close-browser').click()");await delay();await check('native browser close confirmation',"!!document.getElementById('app-confirmation')&&document.activeElement.dataset.confirmation==='cancel'");
    await win.webContents.executeJavaScript("document.querySelector('[data-confirmation=cancel]').click()");await delay();if(browser.getTabs().length!==1)throw new Error('Cancel closed browser.');
    await win.webContents.executeJavaScript("document.getElementById('close-browser').click()");await delay();await win.webContents.executeJavaScript("document.querySelector('[data-confirmation=accept]').click()");await wait('manual close',()=>!browser.getTabs().length);await emit();
    if(otherBrowser.getTabs().length!==1)throw new Error('Closed another bot browser.');
    if(!(await chromium.fromPartition(`persist:pikins-${notebook.id}`).cookies.get({url})).some(cookie=>cookie.name==='resource-test'))throw new Error('Close cleared login storage.');
    await check('globe disappears without reopening preview',`!${row}.querySelector('.globe')&&document.getElementById('close-browser').disabled`);
    await win.webContents.executeJavaScript("document.getElementById('screen-expand').click()");
    await wait('explicit reopen at saved URL',()=>browser.getTabs()[0]?.title==='Resource test');if(view().piState!=='snoozed')throw new Error('Opening browser woke Pi.');
    browser.lastUsed=otherBrowser.lastUsed=Date.now()-10*60_000-1;engine.sweep();if(!browser.getTabs().length||otherBrowser.getTabs().length)throw new Error('Existing hidden/visible browser timeout changed.');
    await hooks.action('browser:show',{visible:false});await emit();
    await win.webContents.executeJavaScript("document.getElementById('settings').click()");await delay();
    await win.webContents.executeJavaScript("document.getElementById('pi-sleep-minutes').closest('.settings-disclosure').open=true;true");
    await check('global integer-minute fields',"document.getElementById('pi-sleep-minutes').value==='1'&&document.getElementById('browser-idle-minutes').value==='10'&&document.getElementById('pi-sleep-minutes').step==='1'");
    for(const bad of ['1.5','1e2','0','1441','']){await win.webContents.executeJavaScript(`(()=>{const input=document.getElementById('pi-sleep-minutes');input.value=${JSON.stringify(bad)};input.dispatchEvent(new Event('input'))})()`);await check('reject invalid minutes',"document.getElementById('save-resources').disabled");}
    await win.webContents.executeJavaScript("document.getElementById('pi-sleep-minutes').value='2';document.getElementById('browser-idle-minutes').value='1440';document.getElementById('pi-sleep-minutes').dispatchEvent(new Event('input'));document.getElementById('save-resources').click()");await wait('resource settings saved',()=>store.data.resources?.piSleepMinutes===2&&store.data.resources.browserIdleMinutes===1440);
    await hooks.shot('resource-settings');
    try{await hooks.action('settings:resources',{piSleepMinutes:1,browserIdleMinutes:1.5});throw new Error('IPC accepted decimal.');}catch(error){if(!(error instanceof Error)||!error.message.includes('whole-number'))throw error;}
    if(store.data.resources?.piSleepMinutes!==2)throw new Error('Invalid settings partially saved.');
    await win.webContents.executeJavaScript("document.querySelector('.dialog-header button').click()");
    await win.webContents.executeJavaScript("for(let i=0;i<2&&!document.getElementById('sidepanel').classList.contains('hidden');i++)document.getElementById('hide-panel').click();document.getElementById('message').value='Keep this browser-launch draft.';document.getElementById('message').focus()");
    await hooks.action('browser:close',{botId:notebook.id});await emit();
    navigationWork=engine.run(notebook.id,'Launch browser fixture');await pageStarted;
    await wait('automatic browser preview opens',()=>browser.visible);await emit();
    await check('space overview opens before load without stealing focus',"!document.getElementById('sidepanel').classList.contains('hidden')&&!document.getElementById('sidepanel').classList.contains('browser-theater')&&document.getElementById('browser-pane').classList.contains('hidden')&&document.getElementById('message').value==='Keep this browser-launch draft.'&&document.activeElement===document.getElementById('message')");
    await hooks.shot('automatic-bot-space');
    await win.webContents.executeJavaScript("document.getElementById('hide-panel').click()");releasePage();await navigationWork;await emit();
    await check('closing during load stays closed',"document.getElementById('sidepanel').classList.contains('hidden')");
    const tabsBefore=browser.getTabs().length;await engine.run(notebook.id,'Navigate existing browser fixture');await emit();
    if(browser.getTabs().length!==tabsBefore)throw new Error('Automatic preview opened an extra tab.');
    await check('existing browser navigation opens space',"!document.getElementById('sidepanel').classList.contains('hidden')&&!document.getElementById('sidepanel').classList.contains('browser-theater')");
    await win.webContents.executeJavaScript("document.getElementById('screen-expand').click()");await engine.run(notebook.id,'Navigate existing browser fixture');await emit();
    await check('already expanded browser remains expanded',"document.getElementById('sidepanel').classList.contains('browser-theater')");
    await win.webContents.executeJavaScript("for(let i=0;i<2&&!document.getElementById('sidepanel').classList.contains('hidden');i++)document.getElementById('hide-panel').click()");
    await engine.run(peer.id,'Launch background browser fixture');await emit();
    if(store.data.activeBotId!==notebook.id)throw new Error('Background launch stole bot selection.');
    await check('background launch leaves current space closed',"document.getElementById('sidepanel').classList.contains('hidden')&&document.getElementById('bot-title').textContent==='Resource notebook'");
    return {piSleep:true,coldHistory:true,resourceIndicators:true,manualBrowserClose:true,resourceSettings:true,automaticBotSpace:true};
  } finally {
    releasePage();if(navigationWork)await navigationWork.catch(()=>{});
    internals.createHost=nativeCreate;await win.webContents.executeJavaScript("document.querySelector('#app-confirmation [data-confirmation=cancel]')?.click()").catch(()=>{});
    for(const bot of fixtures){engine.stop(bot.id);await engine.prepareBotDeletion(bot.id);engine.forgetBot(bot.id);}store.data.bots=store.data.bots.filter(bot=>!fixtures.includes(bot));store.data.resources=settings;store.data.activeBotId=activeId;await store.save();await engine.activate(activeId);await new Promise<void>(resolve=>server.close(()=>resolve()));await emit();
  }
}
