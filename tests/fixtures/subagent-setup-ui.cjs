const {app,BrowserWindow,ipcMain}=require('electron');
const {mkdtempSync,mkdirSync,writeFileSync}=require('node:fs');
const path=require('node:path'),os=require('node:os');
const root=mkdtempSync(path.join(os.tmpdir(),'pikins-setup-ui-'));mkdirSync(path.join(root,'profile'));app.setPath('userData',path.join(root,'profile'));app.disableHardwareAcceleration();
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const watchdog=setTimeout(()=>{console.error('Subagent setup UI timed out');app.exit(1);},45000);
app.whenReady().then(async()=>{
 const {Store,createBot}=await import('../../dist/main/storage/store.js'),{Engine}=await import('../../dist/main/agents/engine.js');
 const {ModelRuntime}=await import('@earendil-works/pi-coding-agent'),{InMemoryCredentialStore}=await import('@earendil-works/pi-ai');
 const {modelThinkingLevels}=await import('../../dist/shared/agents/bot-selection.js');
 const store=new Store(path.join(root,'profile'));
 const win=new BrowserWindow({width:1240,height:900,show:true,backgroundColor:'#000',webPreferences:{preload:path.join(__dirname,'../../dist/preload/preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false}});
 const engine=new Engine(store,win,path.join(root,'profile'),path.join(root,'docfoo')),bot=store.data.bots[0],other=createBot('Other bot');
 const runtime=await ModelRuntime.create({credentials:new InMemoryCredentialStore(),modelsPath:path.join(root,'pi','models.json')});await runtime.setRuntimeApiKey('openai','offline-setup-ui');
 const parent=runtime.getModel('openai','o3-mini'),small=runtime.getModel('openai','gpt-4o-mini');
 engine.modelRuntime=runtime;engine.available=[parent,small];engine.models=[parent,small].map(m=>({key:`${m.provider}/${m.id}`,name:m.name,provider:m.provider,levels:modelThinkingLevels(m)}));
 await store.transaction(()=>{bot.name='Cushy';bot.modelKey='openai/o3-mini';bot.thinking='high';bot.workspace=null;store.data.bots.push(other);store.data.activeBotId=bot.id;});
 let calls=0;
 runtime.streamSimple=(model)=>{calls++;const message={role:'assistant',timestamp:Date.now(),api:model.api,provider:model.provider,model:model.id,stopReason:'stop',content:[{type:'text',text:'Offline child report'}],usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}};return{async *[Symbol.asyncIterator](){yield{type:'done',reason:'stop',message};},async result(){return message;}};};
 const host=await engine.getHost(bot.id),tools=host.session.agent.state.tools,delegate=tools.find(t=>t.name==='subagent'),configure=tools.find(t=>t.name==='configure_subagents');
 const push=()=>{if(!win.isDestroyed())win.webContents.send('app:view',engine.snapshot());};engine.onChange=push;
 const js=code=>win.webContents.executeJavaScript(code);
 async function until(code){for(let i=0;i<120;i++){if(await js(code))return;await delay(40);}throw new Error('UI did not reach: '+code);}
 async function check(name,code){if(!await js(code))throw new Error('Setup UI assertion: '+name);console.log('PIKINS_SETUP_CHECK',name);}
 async function shot(name){let image;for(let i=0;i<4;i++){await delay(200);try{image=await win.capturePage();if(!image.isEmpty())break;}catch{}try{image=await win.webContents.capturePage();if(!image.isEmpty())break;}catch{}}if(!image||image.isEmpty()){console.warn('PIKINS_SUBAGENT_CAPTURE_UNAVAILABLE',name);return;}const file=path.join(root,name+'.png');writeFileSync(file,image.toPNG());console.log('PIKINS_SUBAGENT_SHOT',file);}
 ipcMain.handle('app:action',async(_event,name,p={})=>{
  if(name==='view'){await engine.ensureHistory(store.data.activeBotId);return engine.snapshot();}
  if(name==='window:state')return{maximized:false};
  if(name==='activate'){await engine.activate(p.botId);push();return true;}
  if(name==='chat:history'){await engine.ensureHistory(p.botId);push();return true;}
  if(name==='subagent-setup:workspace'){engine.subagentSetup.assertPending(p.botId,p.id,'workspace');const project=path.join(root,'project');mkdirSync(project,{recursive:true});await store.updateBot(p.botId,b=>{b.workspace=project;});engine.subagentSetup.workspaceChanged(p.botId);push();return true;}
  if(name==='subagent-setup:save'){const result=await engine.subagentSetup.save(p.botId,p.id,p.settings);push();return result;}
  if(name==='subagent-setup:cancel'){const result=engine.subagentSetup.cancel(p.botId,p.id);push();return result;}
  if(name==='speech:status')return{configured:false};
  if(name==='app-update:state')return{phase:'idle'};
  return true;
 });
 try{
  await win.loadFile(path.join(__dirname,'../../dist/renderer/index.html'));await until("document.getElementById('bot-title').textContent==='Cushy'");
  const events=(type,extra)=>Reflect.get(host.session,'_emit').call(host.session,{type,toolCallId:'guided-ui',toolName:'subagent',...extra});
  events('tool_execution_start',{args:{agent:'explore',task:'PRIVATE_TASK_NOT_IN_SETUP'}});
  const invocation=delegate.execute('guided-ui',{agent:'explore',task:'PRIVATE_TASK_NOT_IN_SETUP'},new AbortController().signal,update=>events('tool_execution_update',{args:{},partialResult:update}));
  await until("!!document.querySelector('.subagent-setup-card[data-phase=workspace]')");
  await check('workspace guidance appears inline with no fake child animation',"document.querySelector('.subagent-setup-workspace').textContent.includes('available')&&!document.querySelector('.subagent-orbit')&&!document.querySelector('.subagent-setup-card').textContent.includes('PRIVATE_TASK_NOT_IN_SETUP')");if(calls!==0)throw new Error('Child called before workspace/setup');
  await js("document.querySelector('.subagent-setup-card .primary').click()");await until("!!document.querySelector('.subagent-setup-card[data-phase=models]')");
  await check('one combined form explains purpose and prefills current parent choices',"(()=>{const c=document.querySelector('.subagent-setup-card[data-status=pending]');return c.querySelector('.subagent-setup-description').textContent.includes('smaller components')&&c.querySelectorAll('fieldset').length===2&&[...c.querySelectorAll('select[data-field=model]')].every(s=>s.value==='openai/o3-mini')&&[...c.querySelectorAll('select[data-field=thinking]')].every(s=>s.value==='high')&&c.querySelector('.primary').textContent==='Save & run'})()");
  await shot('subagent-setup-dark');
  await js("(()=>{const c=document.querySelector('.subagent-setup-card[data-status=pending]'),s=c.querySelector('select[data-agent=explore][data-field=model]');s.value='openai/gpt-4o-mini';s.dispatchEvent(new Event('change',{bubbles:true}));const w=c.querySelector('select[data-agent=work][data-field=thinking]');w.value='low';w.dispatchEvent(new Event('change',{bubbles:true}));window.__setup=c;window.__thinking=w;window.__option=w.options[2];})()");
  for(let i=0;i<3;i++){push();await delay(80);}
  await check('streaming updates preserve inputs, drafts and supported thinking choices',"(()=>{const c=document.querySelector('.subagent-setup-card[data-status=pending]');return c===window.__setup&&window.__thinking===c.querySelector('select[data-agent=work][data-field=thinking]')&&window.__thinking.value==='low'&&window.__option===window.__thinking.options[2]&&c.querySelector('select[data-agent=explore][data-field=thinking]').value==='off'&&c.querySelector('select[data-agent=explore][data-field=thinking]').disabled})()");
  await engine.activate(other.id);push();await delay(180);await engine.activate(bot.id);push();await until("!!document.querySelector('.subagent-setup-card[data-status=pending]')");
  await check('bot switching keeps one form and its independent draft selections',"document.querySelector('.subagent-setup-card[data-status=pending]')===window.__setup&&window.__thinking.value==='low'");
  await js("document.querySelector('.subagent-setup-card[data-status=pending] .primary').click()");const result=await invocation;events('tool_execution_end',{result,isError:false});await engine.ensureHistory(bot.id);push();await delay(180);
  if(result.details.status!=='completed'||calls!==1||bot.subagentSettings.explore.modelKey!=='openai/gpt-4o-mini'||bot.subagentSettings.work.thinking!=='low')throw new Error('Confirmed choices did not resume exactly one child');
  console.log('PIKINS_SETUP_CHECK','Save & run persists both independent choices and starts only the requested child');
  const reopened=configure.execute('reopen-ui',{},new AbortController().signal);push();await until("!!document.querySelector('.subagent-setup-card[data-status=pending]')");
  await check('bot-requested reopening uses saved choices and Save-only mode',"(()=>{const c=document.querySelector('.subagent-setup-card[data-status=pending]');return c.querySelector('select[data-agent=explore][data-field=model]').value==='openai/gpt-4o-mini'&&c.querySelector('select[data-agent=work][data-field=thinking]').value==='low'&&c.querySelector('.primary').textContent==='Save'})()");
  await store.updateBot(bot.id,b=>{b.workspace=null;});engine.subagentSetup.workspaceChanged(bot.id);push();await delay(80);
  await check('configuration-only does not need workspace',"document.querySelector('.subagent-setup-card[data-status=pending]').dataset.phase==='models'");
  await js("document.documentElement.dataset.theme='light'");await shot('subagent-setup-light');
  win.setSize(740,800);await delay(120);
  await check('utility type and model rows fit a narrow chat at large chat font size',"(()=>{const c=document.querySelector('.subagent-setup-card[data-status=pending]');document.documentElement.style.setProperty('--chat-font-size','30px');return parseFloat(getComputedStyle(c).fontSize)===13&&c.scrollWidth<=c.clientWidth+1})()");
  await js("document.querySelector('.subagent-setup-card[data-status=pending] .secondary').click()");const cancelled=await reopened;
  if(cancelled.details.status!=='cancelled'||calls!==1)throw new Error('Cancel started fallback work');
  console.log('PIKINS_SETUP_CHECK','Cancel retains saved choices and starts no child');
  console.log('PIKINS_SUBAGENT_SETUP_UI_READY');
  clearTimeout(watchdog);await engine.shutdownForUpdate();win.destroy();app.quit();
 }catch(error){console.error(error);clearTimeout(watchdog);await engine.shutdownForUpdate().catch(()=>{});win.destroy();app.exit(1);}
});
