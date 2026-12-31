import { clipboard, dialog, type BrowserWindow } from 'electron';
import { readFileSync, existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import type { Engine } from '../agents/engine.js';
import type { AuthController } from '../providers/auth.js';
import type { AppView } from '../../shared/contracts/ipc.js';
import type { AssistantResponses } from '../chat/assistant-responses.js';

export async function correctnessUiSmoke(engine:Engine,auth:AuthController,win:BrowserWindow,root:string,publish:(view:AppView)=>void) {
  const runtime=engine.getRuntime()!,original={login:runtime.login,providers:runtime.getProviders,status:runtime.getProviderAuthStatus,refresh:engine.refreshModels,save:dialog.showSaveDialog};
  const js=<T>(code:string)=>win.webContents.executeJavaScript(code).catch(error=>{console.error('PIKINS_CORRECTNESS_JS_ERROR',code.slice(0,180));throw error;}) as Promise<T>,delay=()=>new Promise(resolve=>setTimeout(resolve,40));
  const wait=async(label:string,code:string)=>{for(let i=0;i<150;i++){if(await js<boolean>(code))return;await delay();}throw new Error(`Correctness UI timeout: ${label}`);};
  const close=()=>js("document.querySelector('#modal:not(.hidden) .dialog-header button')?.click();true");
  const id='correctness-login',answers:string[]=[];let mode:'prompt'|'steps'|'waiting'='prompt';
  const start=async()=>{
    await js("document.getElementById('settings').click();document.getElementById('providers-tab').click();true");
    await wait('offline provider row',`!!document.querySelector('.provider-row[data-provider-id="${id}"] button')`);
    await js(`document.querySelector('.provider-row[data-provider-id="${id}"] button').click();true`);
    await wait('login owns dialog',"document.querySelector('#dialog-title')?.textContent==='Connect provider'");
    for(let i=0;i<150&&!auth.busy;i++)await delay();if(!auth.busy)throw new Error('Login dialog did not own a main-process attempt.');
  };
  const dismiss=async(route:string)=>{
    if(route==='Escape')await js("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));true");
    else if(route==='backdrop')await js("document.getElementById('modal').click();true");
    else if(route==='Cancel')await js("[...document.querySelectorAll('#modal button')].find(button=>button.textContent==='Cancel login').click();true");
    else await close();
    for(let i=0;i<150&&auth.busy;i++)await delay();if(auth.busy)throw new Error(`${route} left a hidden login busy.`);
    await delay();if(!await js<boolean>("document.getElementById('modal').classList.contains('hidden')"))throw new Error(`${route} reopened provider settings after cancellation.`);
  };
  const saved=path.join(root,'complete-answer.md'),canceled=path.join(root,'canceled-answer.md');
  const responses=(engine as unknown as {responses:AssistantResponses}).responses,botId=engine.snapshot().data.activeBotId,previousDraft=responses.draft(botId);
  try{
    runtime.getProviders=(()=>[...original.providers.call(runtime),{id,name:'Offline login fixture',auth:{apiKey:{name:'API key',login:async()=>{}}}}]) as typeof runtime.getProviders;
    runtime.getProviderAuthStatus=(providerId=>providerId===id?{configured:false}:original.status.call(runtime,providerId)) as typeof runtime.getProviderAuthStatus;
    runtime.login=async(providerId,type,interaction)=>{
      if(providerId!==id)return original.login.call(runtime,providerId,type,interaction);
      if(mode==='waiting'){await new Promise<never>((_resolve,reject)=>{const abort=()=>reject(new Error('Fixture login cancelled.'));if(interaction.signal?.aborted)abort();else interaction.signal?.addEventListener('abort',abort,{once:true});});throw new Error('Waiting fixture unexpectedly finished.');}
      answers.push(await interaction.prompt({type:'secret',message:'Offline fixture key'}));
      if(mode==='steps')answers.push(await interaction.prompt({type:'select',message:'Offline second step',options:[{id:'yes',label:'Use fixture account'},{id:'no',label:'Other fixture account'}]}));
      return {type:'api_key',key:'offline-fixture'};
    };
    engine.refreshModels=()=>original.refresh.call(engine,false,false);
    for(const route of ['X','Escape','backdrop','Cancel']){
      console.log('PIKINS_CORRECTNESS_STAGE','login dismissal',route);
      mode='prompt';await start();await wait('secret input',"document.querySelector('#modal input')?.type==='password'");await dismiss(route);
    }
    console.log('PIKINS_CORRECTNESS_STAGE','browser waiting and multi-step');
    mode='waiting';await start();await dismiss('X');
    mode='steps';await start();await wait('multi-step key',"document.querySelector('#modal input')?.type==='password'");
    await js("document.querySelector('#modal input').value='offline-fixture';[...document.querySelectorAll('#modal button')].find(button=>button.textContent==='Continue').click();true");
    await wait('second step remains visible',"[...document.querySelectorAll('#modal button')].some(button=>button.textContent==='Use fixture account')");if(!auth.busy)throw new Error('Submitting a step cancelled the login.');
    await js("[...document.querySelectorAll('#modal button')].find(button=>button.textContent==='Use fixture account').click();true");
    await wait('successful login returns to providers',"document.querySelector('#dialog-title')?.textContent==='Settings & providers'");
    if(auth.busy||answers.join(',')!=='offline-fixture,yes')throw new Error('Multi-step auth did not finish exactly once.');await close();

    console.log('PIKINS_CORRECTNESS_STAGE','complete long answers');
    const text='x'.repeat(49999)+'\u{1F642}\n```ts\n'+('const complete = "汉\u{1F642}";\n'.repeat(3000))+'```\n[Citation](https://example.invalid)\nEND_SENTINEL';
    responses.set(botId,{id:'correctness-answer',text:text.slice(0,-12),time:2,state:'streaming'});publish(engine.snapshot());
    await wait('bounded streaming preview',"!!document.querySelector('#transcript .long-answer [data-answer=copy]')");
    responses.set(botId,{id:'correctness-answer',text,time:2,state:'streaming'});publish(engine.snapshot());await delay();await js("document.querySelector('#transcript .long-answer [data-answer=copy]').click();true");
    for(let i=0;i<150&&clipboard.readText()!==text;i++)await delay();if(clipboard.readText()!==text)throw new Error('Streaming copy used a stale/truncated snapshot.');
    responses.set(botId,{id:'correctness-answer',text,time:2,state:'done'});publish(engine.snapshot());
    await wait('completed preview',"!!document.querySelector('#transcript .long-answer [data-answer=expand]')");
    await js("document.querySelector('#transcript .long-answer [data-answer=expand]').click();true");
    if(!await js<boolean>(`document.querySelector('#transcript .long-answer-text').textContent===${JSON.stringify(text)}&&!document.querySelector('#transcript .long-answer-text').hidden`))throw new Error('Full-answer expansion lost text.');
    dialog.showSaveDialog=(async()=>({canceled:false,filePath:saved})) as typeof dialog.showSaveDialog;
    await js("document.querySelector('#transcript .long-answer [data-answer=export]').click();true");await wait('native export action',"document.querySelector('#transcript .long-answer [role=status]')?.textContent==='Complete text saved.'");
    if(readFileSync(saved,'utf8')!==text)throw new Error('Answer export lost its tail/code/Unicode.');
    dialog.showSaveDialog=(async()=>({canceled:true,filePath:canceled})) as typeof dialog.showSaveDialog;
    await js("document.querySelector('#transcript .long-answer [data-answer=export]').click();true");await wait('cancel restores export control',"!document.querySelector('#transcript .long-answer [data-answer=export]').disabled");if(existsSync(canceled))throw new Error('Cancelled export wrote a file.');
    return {loginDismissal:true,loginMultiStep:true,longAnswerComplete:true,longAnswerExport:true};
  }finally{
    auth.cancel();runtime.login=original.login;runtime.getProviders=original.providers;runtime.getProviderAuthStatus=original.status;engine.refreshModels=original.refresh;dialog.showSaveDialog=original.save;
    responses.clear(botId);if(previousDraft)responses.set(botId,{id:previousDraft.id!,text:previousDraft.text,time:previousDraft.time!,state:previousDraft.responseState??'done'},previousDraft.collaborationId);
    await close();publish(engine.snapshot());clipboard.clear();rmSync(saved,{force:true});rmSync(canceled,{force:true});
  }
}
