import { nativeImage,dialog,clipboard, type BrowserWindow } from 'electron';
import { mkdirSync,writeFileSync,readFileSync,existsSync } from 'node:fs';
import path from 'node:path';
import { Media } from '../media/media.js';
import type { Engine } from '../agents/engine.js';
import { createBot, type Store } from '../storage/store.js';
import type { AppView,ChatDraft } from '../../shared/contracts/ipc.js';
export async function mediaSkillsUiSmoke(engine:Engine,store:Store,win:BrowserWindow,root:string,hooks:{action:(name:string,payload?:unknown)=>Promise<unknown>;publish:(view:AppView)=>void;shot:(name:string)=>Promise<void>}){
 const originalOpen=dialog.showOpenDialog,originalSave=dialog.showSaveDialog;
 const previousClipboard={text:clipboard.readText(),html:clipboard.readHTML(),rtf:clipboard.readRTF(),image:clipboard.readImage()};
 const active=store.data.activeBotId,source=store.bot(active),bot=createBot('Media fixture');Object.assign(bot,{modelKey:source.modelKey,defaultModelKey:source.defaultModelKey,thinking:source.thinking,defaultThinking:source.defaultThinking});await store.transaction(()=>{store.data.bots.push(bot);});
 const oldAppearance={...store.data.appearance};
 const js=<T>(code:string)=>win.webContents.executeJavaScript(code) as Promise<T>,delay=()=>new Promise(r=>setTimeout(r,100));
 const check=async(name:string,code:string)=>{if(!await js<boolean>(code))throw new Error(`Media/skills UI failed: ${name}`);};
 const wait=async(name:string,code:string)=>{for(let i=0;i<60;i++){if(await js<boolean>(code))return;await delay();}throw new Error(`Media/skills UI timeout: ${name}`);};
 const close=()=>js("document.querySelector('#modal:not(.hidden) .dialog-header button')?.click();true");
 const publish=async()=>{await engine.ensureHistory(store.data.activeBotId);hooks.publish(engine.snapshot());await delay();};
 let recordId:string|undefined;
 try {
  await close();await hooks.action('activate',{botId:bot.id});await publish();
  await js("document.getElementById('plugins').click();document.querySelectorAll('.catalogue-tabs button')[1].click();document.querySelector('.skill-catalogue-controls .primary').click();true");
  await check('app-owned editor and separate tab',"document.querySelector('.skill-editor')&&document.querySelector('.skill-name')&&document.querySelector('.skill-body')");
  const {skillEditorUiSmoke}=await import('./ui-skill-editor-smoke.js');await skillEditorUiSmoke(win,()=>engine.skills.list().length);
  await close();await js("document.getElementById('plugins').click();document.querySelectorAll('.catalogue-tabs button')[1].click();document.querySelector('.skill-catalogue-controls .primary').click();true");
  await js("document.querySelector('.skill-name').value='ui-pdf-scan';document.querySelector('.skill-description-input').value='UI fixture description for every bot.';document.querySelector('.skill-body').value='# Workflow\\n\\nUI_SKILL_BODY_ONLY_ON_DEMAND';document.querySelector('.skill-editor .button-row .primary').click();true");
  await wait('draft saved',"document.querySelector('.skill-card[data-skill-name=ui-pdf-scan]')?.textContent.includes('#ui-pdf-scan')");
  const record=engine.skills.list().find(s=>s.name==='ui-pdf-scan')!;recordId=record.id;
  if(!record||record.installed)throw new Error('New skills must be uninstalled.');
  await check('selected Skills tab is styled',"document.querySelector('.catalogue-tabs .active')?.textContent==='Skills'");
  await check('persistent coloured initials',"(()=>{const n=document.querySelector('.skill-card[data-skill-name=ui-pdf-scan] .skill-logo');return n.textContent==='UPS' || n.textContent==='UP'})()");
  await js("document.querySelector('.skill-card[data-skill-name=ui-pdf-scan] .button-row .primary').click();true");await wait('skill installed',"document.querySelector('.skill-card[data-skill-name=ui-pdf-scan]')?.textContent.includes('Installed · all bots')");
  await js("document.querySelector('.skill-card[data-skill-name=ui-pdf-scan] .skill-details summary').click();true");await wait('details loaded',"document.querySelector('.skill-card[data-skill-name=ui-pdf-scan] .skill-instructions').textContent.includes('UI_SKILL_BODY_ONLY_ON_DEMAND')");await hooks.shot('skills-catalogue-dark');
  await js("[...document.querySelectorAll('.skill-card .button-row button')].find(b=>b.textContent==='Edit').click();true");await wait('guided editor loaded',"document.querySelector('.skill-editor .skill-name')?.value==='ui-pdf-scan'");
  await js("document.querySelectorAll('.skill-editor-tabs button')[1].click();true");await wait('raw editor visible',"!document.querySelector('.skill-raw').classList.contains('hidden')");
  await js("document.querySelector('.skill-raw').value=document.querySelector('.skill-raw').value.replace('---\\nname:','---\\nmetadata:\\n  test: preserved\\nname:');document.querySelectorAll('.skill-editor-tabs button')[0].click();true");await wait('Fields uses the edited raw document',"document.querySelector('.skill-body').value.includes('UI_SKILL_BODY_ONLY_ON_DEMAND')&&document.querySelector('.skill-editor-tabs .active').textContent==='Fields'&&document.querySelectorAll('.skill-editor-tabs button').length===2&&document.querySelector('.skill-editor-status').textContent===''");
  await js("document.querySelector('.skill-editor .button-row .primary').click();true");await wait('edited skill saved',"!!document.querySelector('.skill-card')");
  if(engine.skills.get(record.id).color!==record.color||!engine.skills.get(record.id).installed||!engine.skills.document(record.id).markdown.includes('test: preserved'))throw new Error('Editing changed install/logo or lost metadata.');
  const exportFile=path.join(root,'skill-export.md');dialog.showSaveDialog=(async()=>({canceled:false,filePath:exportFile})) as typeof dialog.showSaveDialog;
  await js("[...document.querySelectorAll('.skill-card[data-skill-name=ui-pdf-scan] .button-row button')].find(b=>b.textContent==='Export').click();true");for(let i=0;i<60&&!existsSync(exportFile);i++)await delay();if(readFileSync(exportFile,'utf8')!==engine.skills.document(record.id).markdown)throw new Error('Native Markdown export did not round trip.');
  dialog.showOpenDialog=(async()=>({canceled:false,filePaths:[exportFile]})) as typeof dialog.showOpenDialog;
  await js("document.querySelector('.skill-catalogue-controls .secondary').click();true");await wait('import review',"!!document.querySelector('.skill-editor')");
  await js("document.querySelector('.skill-editor .button-row .primary').click();true");await wait('duplicate confirmation',"!!document.getElementById('app-confirmation')");await js("document.querySelector('[data-confirmation=accept]').click();true");await wait('duplicate replacement',"!!document.querySelector('.skill-card')");if(engine.skills.list().filter(s=>s.name==='ui-pdf-scan').length!==1||engine.skills.get(record.id).color!==record.color)throw new Error('Import collision lost identity.');await close();
  const host=await engine.getHost(bot.id),originalPrompt=host.session.prompt;let received='';
  host.session.prompt=async(text,options)=>{
   received=text;const now=Date.now(),content=options?.images?.length?[{type:'text' as const,text},...options.images]:text;
   const user={role:'user' as const,content,timestamp:now};host.session.sessionManager.appendMessage(user);host.session.agent.state.messages.push(user);
   const assistant={role:'assistant' as const,content:[{type:'text' as const,text:'The actual images are shared below.'}],api:'openai-completions' as const,provider:'openai',model:'smoke-fixture',usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}},stopReason:'stop' as const,timestamp:now+1};host.session.sessionManager.appendMessage(assistant);host.session.agent.state.messages.push(assistant);
  };
  const pixels=Buffer.alloc(64*40*4);for(let i=0;i<pixels.length;i+=4){pixels[i]=110;pixels[i+1]=175;pixels[i+2]=80;pixels[i+3]=255;}const png=nativeImage.createFromBitmap(pixels,{width:64,height:40}).toPNG();
  try{
   await engine.media.put(nativeImage.createFromBuffer(png).toJPEG(85),'JPEG fixture.jpg');
   const webp=await engine.media.put(Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEAAQAcJaQAA3AA/v89WAAAAA==','base64'),'WebP fixture.webp');
   const webpPreview=await engine.media.displayData(webp,true);if(nativeImage.createFromBuffer(Buffer.from(webpPreview.data,'base64')).getSize().width!==1||(await engine.media.clipboardImage(webp)).getSize().width!==1)throw new Error('WebP preview/copy failed.');
   const unsentPixels=Buffer.from(pixels);unsentPixels[0]=210;const unsentPng=nativeImage.createFromBitmap(unsentPixels,{width:64,height:40}).toPNG();
   const unsent=await hooks.action('chat:attach-data',{botId:bot.id,files:[{name:'Discarded draft.png',data:unsentPng.toString('base64')}]}) as ChatDraft['attachment'];
   await hooks.action('chat:discard-attachment',{botId:bot.id,id:unsent!.id});let draftRemoved=false;try{engine.media.read(unsent!.images![0]!);}catch{draftRemoved=true;}if(!draftRemoved)throw new Error('Discarded unsent images were archived.');
   const attachment=await hooks.action('chat:attach-data',{botId:bot.id,files:[{name:'User photograph.png',data:png.toString('base64')}]}) as ChatDraft['attachment'];
   if(!attachment?.images?.length)throw new Error('Image attachment previews missing.');
   await hooks.action('chat:send',{botId:bot.id,text:'Use #ui-pdf-scan to review this photo.',attachmentId:attachment.id});
   for(let i=0;i<60&&engine.isBusy(bot.id);i++)await delay();await publish();
   if(!received.includes('UI_SKILL_BODY_ONLY_ON_DEMAND')||!host.session.systemPrompt.includes('UI fixture description')||host.session.systemPrompt.includes('UI_SKILL_BODY_ONLY_ON_DEMAND'))throw new Error('Native progressive disclosure or # expansion failed.');
   await wait('user image decoded',"document.querySelector('.message.user .chat-gallery img')?.naturalWidth>0");
   await check('clean original query',"!document.querySelector('.message.user').textContent.includes('UI_SKILL_BODY_ONLY_ON_DEMAND')&&document.querySelector('.message.user').textContent.includes('#ui-pdf-scan')");
   const input=$code('Use #ui-p');await js(input);await wait('# autocomplete',"document.querySelector('.skill-menu:not([hidden]) .skill-option')?.textContent.includes('#ui-pdf-scan')");await hooks.shot('skill-autocomplete');
   await js("document.getElementById('message').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));true");await check('Enter selects instead of sending',"document.getElementById('message').value==='Use #ui-pdf-scan '");
   await js("document.getElementById('message').value='';document.getElementById('message').dispatchEvent(new Event('input',{bubbles:true}));document.getElementById('message').blur();true");
   const encoded=JSON.stringify(png.toString('base64'));
   await js(`(()=>{const bytes=Uint8Array.from(atob(${encoded}),c=>c.charCodeAt(0)),input=document.getElementById('message'),first=new File([bytes],'Clipboard one.png',{type:'image/png'}),second=new File([bytes],'Dropped two.png',{type:'image/png'});const read=first.arrayBuffer.bind(first);Object.defineProperty(first,'arrayBuffer',{value:()=>new Promise(resolve=>setTimeout(()=>read().then(resolve),250))});const clip=new DataTransfer();clip.items.add(first);input.focus();input.dispatchEvent(new ClipboardEvent('paste',{clipboardData:clip,bubbles:true,cancelable:true}));const drop=new DataTransfer();drop.items.add(second);document.querySelector('.composer').dispatchEvent(new DragEvent('drop',{dataTransfer:drop,bubbles:true,cancelable:true}));return true})()`);
   await check('send waits for attachment preparation',"document.getElementById('send').disabled");await wait('overlapping paste and drop merge',"document.querySelector('#attachment-chip .chat-gallery')?.dataset.count==='2'");await check('both attachment names retained',"document.querySelector('#attachment-chip').textContent.includes('Clipboard one.png')&&document.querySelector('#attachment-chip').textContent.includes('Dropped two.png')");
   await js("document.querySelector('#attachment-chip .chip').click();document.getElementById('message').blur();true");await wait('draft discarded',"document.querySelectorAll('#attachment-chip .chat-gallery').length===0");
   const workspace=path.join(root,'ui-image-workspace');mkdirSync(workspace,{recursive:true});writeFileSync(path.join(workspace,'photo.png'),png);bot.workspace=workspace;await store.save();
   const result=await engine.media.sharingTool(bot).execute('gallery',{images:Array.from({length:5},(_,i)=>({path:'photo.png',caption:`Photo ${i+1}.png`}))},new AbortController().signal,undefined,{} as never);
   const message={role:'toolResult' as const,toolName:'share_images',toolCallId:'gallery',content:result.content,details:result.details,isError:false,timestamp:Date.now()};host.session.sessionManager.appendMessage(message);host.session.agent.state.messages.push(message);
   const image=await engine.media.put(png,'Browser screenshot.png',{source:'https://example.com',capturedAt:Date.now()});const screenshot={role:'toolResult' as const,toolName:'screenshot',toolCallId:'shot',content:[{type:'text' as const,text:'Shared actual screenshot.'}],details:{chatImages:[{...image}]},isError:false,timestamp:Date.now()+1};host.session.sessionManager.appendMessage(screenshot);host.session.agent.state.messages.push(screenshot);await publish();
   await wait('gallery and screenshot previews',"document.querySelectorAll('.shared-images .chat-gallery').length===2&&[...document.querySelectorAll('.shared-images img')].every(n=>n.naturalWidth>0)");
   await check('group overflow and capture caption',"document.querySelector('.gallery-more').textContent==='+2'&&document.querySelector('.image-caption').textContent.includes('example.com')");await hooks.shot('chat-image-gallery-dark');
   await js("document.querySelector('.shared-images .image-tile').click();true");await wait('viewer original image',"document.querySelector('.image-viewer-stage img')?.naturalWidth===64");await hooks.shot('chat-image-viewer');
   await check('zoom save copy controls',"document.querySelector('.image-viewer-controls').textContent.includes('Copy image')&&document.querySelector('.image-viewer-controls').textContent.includes('Save image')");
   await js("document.querySelector('.image-viewer-controls [aria-label=\"Zoom in\"]').click();true");await check('viewer zoom changes size',"document.querySelector('.image-viewer-stage img').style.width==='96px'");
   const imageExport=path.join(root,'image-export.png');dialog.showSaveDialog=(async()=>({canceled:false,filePath:imageExport})) as typeof dialog.showSaveDialog;
   await js("[...document.querySelectorAll('.image-viewer-controls button')].find(b=>b.textContent==='Copy image').click();[...document.querySelectorAll('.image-viewer-controls button')].find(b=>b.textContent==='Save image').click();true");for(let i=0;i<60&&!existsSync(imageExport);i++)await delay();if(!readFileSync(imageExport).equals(png)||clipboard.readImage().getSize().width!==64)throw new Error('Save/copy did not use the original image.');await close();
   const reopened=new Media(root);if(!reopened.read(image).equals(png))throw new Error('Images did not survive a service restart.');
   await hooks.action('settings:appearance',{...oldAppearance,theme:'light'});await publish();await hooks.shot('chat-image-gallery-light');
   await js("document.getElementById('plugins').click();document.querySelectorAll('.catalogue-tabs button')[1].click();true");await hooks.shot('skills-catalogue-light');await close();
   await hooks.action('skills:install',{id:record.id,installed:false});
   await assertRejected(()=>hooks.action('chat:send',{botId:bot.id,text:'Use #ui-pdf-scan'}),'inactive skill');
   await assertRejected(()=>hooks.action('chat:clear',{botId:bot.id}),'continuous chat Clear');await publish();await check('continuous image previews',"document.querySelectorAll('#transcript .chat-gallery').length>0&&document.getElementById('clear-chat').classList.contains('hidden')");if(!reopened.read(image).equals(png))throw new Error('Continuous chat lost image assets.');
  }finally{host.session.prompt=originalPrompt;}
  return {chatImages:true,imageViewer:true,imageHistory:true,imagePasteDrop:true,skillsCatalogue:true,skillReferences:true,skillMarkdownRoundTrip:true};
 }finally{
  dialog.showOpenDialog=originalOpen;dialog.showSaveDialog=originalSave;clipboard.write(previousClipboard);
  await close();if(recordId&&engine.skills.list().some(s=>s.id===recordId))await engine.skills.delete(recordId);await engine.prepareBotDeletion(bot.id);engine.forgetBot(bot.id);await store.transaction(()=>{store.data.bots=store.data.bots.filter(item=>item.id!==bot.id);store.data.activeBotId=active;});await hooks.action('activate',{botId:active});await hooks.action('settings:appearance',oldAppearance);await publish();
 }
}
function $code(text:string){return `(()=>{const i=document.getElementById('message');i.value=${JSON.stringify(text)};i.focus();i.setSelectionRange(i.value.length,i.value.length);i.dispatchEvent(new Event('input',{bubbles:true}));return true})()`;}
async function assertRejected(call:()=>Promise<unknown>,label:string){let rejected=false;try{await call();}catch{rejected=true;}if(!rejected)throw new Error(`Expected rejection: ${label}`);}
