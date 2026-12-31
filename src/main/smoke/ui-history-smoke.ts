import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import type { BrowserWindow } from "electron";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import type { Engine } from "../agents/engine.js";
import { createBot, type Store } from "../storage/store.js";
import type { AppView } from "../../shared/contracts/ipc.js";
import { configureMemoryLearning } from '../../shared/chat/memory/memory.js';
import { historySendUiSmoke } from './ui-history-send-smoke.js';
import { compactSnapshot } from '../chat/compaction/background-compaction.js';
import { compactionSettings } from '../../shared/app/compaction.js';

type Item = Parameters<AgentSession["sessionManager"]["appendMessage"]>[0];
const delay = () => new Promise(resolve => setTimeout(resolve, 120));
const assistant = (text: string, timestamp: number): Extract<Item, { role: "assistant" }> => ({
  role: "assistant", content: [{ type: "text", text }], timestamp, stopReason: "stop", api: "openai-completions", provider: "openai", model: "offline-history-fixture",
  usage: { input: 100, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 110, cost: { input: .009, output: .001, cacheRead: 0, cacheWrite: 0, total: .01 } },
});

export async function historyUiSmoke(engine: Engine, store: Store, win: BrowserWindow, root: string, hooks: {
  publish: (view: AppView) => void; action: (name: string, payload: unknown) => Promise<unknown>; shot: (name: string) => Promise<void>;
}): Promise<{ undo: boolean; compaction: boolean; clearRemoved: boolean; sessionControls: boolean } & Awaited<ReturnType<typeof historySendUiSmoke>>> {
  const previousChange = engine.onChange;
  engine.onChange = () => hooks.publish(engine.snapshot());
  const activeId = store.data.activeBotId, bot = createBot("History fixture", "#8ac76c");
  bot.instructions = "A careful developer who prefers focused changes."; bot.memory = ["Keep notes concise."];
  configureMemoryLearning(bot, false);
  bot.workspace = path.join(root, "history-workspace"); mkdirSync(bot.workspace, { recursive: true });
  const workspaceFile = path.join(bot.workspace, "keep.txt"); writeFileSync(workspaceFile, "Created by the old conversation; never revert this file.");
  store.data.bots.push(bot); await store.save();
  const routine = await hooks.action("routine:add", { botId: bot.id, name: "Keep this routine", prompt: "Retain this task", schedule: { kind: "interval", minutes: 1440 } });
  const profile = () => JSON.stringify({ name: bot.name, role: bot.role, instructions: bot.instructions, memory: bot.memory, appendPrompt: bot.appendPrompt, workspace: bot.workspace, modelKey: bot.modelKey, thinking: bot.thinking });
  const savedProfile = profile(), savedRoutine = JSON.stringify(routine);
  const emit = async () => { await engine.ensureHistory(store.data.activeBotId);hooks.publish(engine.snapshot()); await delay(); };
  const check = async (stage: string, script: string) => {
    try { if (!await win.webContents.executeJavaScript(script)) throw new Error(`History UI check failed: ${stage}`); }
    catch (error) { const view=engine.snapshot().views.find(item=>item.bot.id===bot.id);console.error('PIKINS_HISTORY_CHECK_FAILED',stage,{busy:view?.busy,trimming:view?.trimming,archived:!!bot.transcript},await win.webContents.executeJavaScript("JSON.stringify({noticeHidden:document.getElementById('compaction-notice').classList.contains('hidden'),editable:[...document.querySelectorAll('.query-edit')].filter(button=>!button.classList.contains('hidden')).length,divider:!!document.querySelector('.compaction-divider')})")); throw error; }
    console.log('PIKINS_HISTORY_CHECK',stage);
  };
  const wait = async (stage: string, script: string) => {
    for (let i = 0; i < 120; i++) { if (await win.webContents.executeJavaScript(script)) return; await delay(); }
    await check(stage, script);
  };
  const unchanged = () => {
    if (profile() !== savedProfile || JSON.stringify(store.data.routines.find(item => item.botId === bot.id)) !== savedRoutine || readFileSync(workspaceFile, "utf8") !== "Created by the old conversation; never revert this file.") throw new Error("Session controls modified unrelated bot data.");
  };
  try {
    await hooks.action("activate", { botId: bot.id }); const host = await engine.getHost(bot.id);
    const append = (message: Item) => { const id = host.session.sessionManager.appendMessage(message); host.session.agent.state.messages = host.session.sessionManager.buildSessionContext().messages; return id; };
    const at = Date.now();
    append({ role: "user", content: "Keep this earlier request.", timestamp: at });
    const earlier=assistant("Keep this earlier reply.",at+1);earlier.content.push({type:"thinking",thinking:"Offline context that must compact away. ".repeat(80)});append(earlier);
    const target = append({ role: "user", content: "Revise this particular query.", timestamp: at + 2 }); append(assistant("Remove this reply.", at + 3));
    append({ role: "user", content: "Remove this later query too.", timestamp: at + 4 }); append(assistant("Remove this later reply too.", at + 5));
    await emit();
    await win.webContents.executeJavaScript("if(!document.getElementById('sidepanel').classList.contains('hidden'))document.getElementById('hide-panel').click()");
    await check("header and edit hooks", "(()=>{const edit=document.getElementById('edit-bot'),compact=document.getElementById('compact-chat'),clear=document.getElementById('clear-chat'),hooks=[...document.querySelectorAll('.query-edit')];window.__historyReply=document.querySelector('.message.assistant');return !compact&&edit.nextElementSibling===clear&&clear.classList.contains('hidden')&&clear.nextElementSibling.id==='docfoo-browse'&&clear.nextElementSibling.classList.contains('hidden')&&clear.nextElementSibling.nextElementSibling.id==='open-workspace'&&clear.textContent.trim()==='Clear'&&clear.querySelector('svg[data-icon=fresh-chat]')?.querySelectorAll('path').length===2&&!clear.disabled&&hooks.length===3&&hooks.every(button=>{const b=button.getBoundingClientRect(),q=button.closest('.bubble').getBoundingClientRect();return button.dataset.entryId&&!button.disabled&&button.getAttribute('aria-label')==='Edit query'&&b.width<=28&&q.right-b.right<=10&&q.bottom-b.bottom<=8})})()");

    let release = () => {}, started = () => {};
    const blocker = new Promise<void>(resolve => { release = resolve; }), began = new Promise<void>(resolve => { started = resolve; });
    const originalPrompt = host.session.prompt;
    host.session.prompt = async () => { started(); await blocker; };
    const running = engine.run(bot.id, "Offline busy fixture"); await began;
    try {
      await emit();
      await check("busy controls", "!document.getElementById('compact-chat')&&document.getElementById('clear-chat').disabled&&[...document.querySelectorAll('.query-edit')].every(button=>button.disabled)");
      for (const name of ["undo", "compact", "clear", "edit"]) {
        if (!await hooks.action(`chat:${name}`, { botId: bot.id, entryId: target, text:"Do not apply this while busy" }).then(() => false, () => true)) throw new Error("A busy bot accepted a history edit.");
      }
    } finally { release(); await running; host.session.prompt = originalPrompt; }
    const permission = engine.approvals.request(bot.id, "history-fixture", "Wait for explicit approval.");
    await store.flush();await emit(); await check("approval disables controls", "!document.getElementById('compact-chat')&&document.getElementById('clear-chat').classList.contains('hidden')");
    if (!await engine.undo(bot.id, target).then(() => false, () => true)) throw new Error("Undo accepted a pending approval.");
    engine.approvals.cancelBot(bot.id); await permission; await store.flush();await emit();
    await wait('history controls re-enabled',"!document.getElementById('clear-chat').disabled&&[...document.querySelectorAll('.query-edit')].every(button=>!button.disabled)");

    const clickEdit=`document.querySelector('.query-edit[data-entry-id=${JSON.stringify(target)}]').click()`;
    const oldFile=host.session.sessionFile!,originalTree=readFileSync(oldFile,"utf8"),originalLeaf=host.session.sessionManager.getLeafId();
    await win.webContents.executeJavaScript("document.getElementById('message').value='Keep this separate composer draft.'");
    await win.webContents.executeJavaScript(clickEdit);
    await wait("inline editor loaded","document.querySelector('.query-edit-input')?.value==='Revise this particular query.'");
    await check("inline, not popup","document.getElementById('modal').classList.contains('hidden')&&document.querySelector('.query-editor').closest('.message.user')&&document.querySelector('.query-edit-save').disabled&&document.querySelectorAll('.message.user').length===3");
    await win.webContents.executeJavaScript("(()=>{const input=document.querySelector('.query-edit-input');input.value='Updated query.\\nInclude concrete details.';input.dispatchEvent(new Event('input'));input.setSelectionRange(4,8);window.__inlineInput=input;window.__inlineEditor=document.querySelector('.query-editor')})()");
    await emit();
    await check("stable edit draft","window.__inlineInput===document.querySelector('.query-edit-input')&&window.__inlineInput.selectionStart===4&&!document.querySelector('.query-edit-save').disabled&&document.getElementById('send').disabled");
    await hooks.action("activate",{botId:activeId});await emit();
    await check("edit scoped to its bot","!document.querySelector('.query-editor')&&document.getElementById('message').value!=='Keep this separate composer draft.'");
    await hooks.action("activate",{botId:bot.id});await emit();
    await check("draft survives bot switch","window.__inlineEditor===document.querySelector('.query-editor')&&document.querySelector('.query-edit-input').value==='Updated query.\\nInclude concrete details.'&&document.getElementById('message').value==='Keep this separate composer draft.'");
    const [width,height]=win.getSize();win.setSize(900,590);await delay();
    await check("responsive inline editor","(()=>{const form=document.querySelector('.query-editor'),input=form.querySelector('textarea');return form.scrollWidth<=form.clientWidth&&input.getBoundingClientRect().width>250&&form.querySelector('.query-edit-save').getBoundingClientRect().bottom<=document.getElementById('transcript').getBoundingClientRect().bottom})()");
    await win.webContents.executeJavaScript("(()=>{const input=document.querySelector('.query-edit-input');input.value='Long edited line.\\n'.repeat(180);input.dispatchEvent(new Event('input'))})()");
    await check("long inline query scrolls, actions stay visible","(()=>{const form=document.querySelector('.query-editor'),input=form.querySelector('textarea'),button=form.querySelector('.query-edit-save').getBoundingClientRect(),box=document.getElementById('transcript').getBoundingClientRect();return input.scrollHeight>input.clientHeight&&button.top>=box.top&&button.bottom<=box.bottom})()");
    await win.webContents.executeJavaScript("(()=>{const input=document.querySelector('.query-edit-input');input.value='Updated query.\\nInclude concrete details.';input.dispatchEvent(new Event('input'))})()");
    win.setSize(width,height);await delay();await hooks.shot("inline-query-edit");
    await win.webContents.executeJavaScript("document.querySelector('.query-edit-cancel').click()");
    await check("cancel preserves transcript","!document.querySelector('.query-editor')&&document.querySelectorAll('.message.user').length===3&&document.getElementById('transcript').textContent.includes('Remove this later reply too.')&&document.getElementById('message').value==='Keep this separate composer draft.'");
    if(host.session.sessionManager.getLeafId()!==originalLeaf||readFileSync(oldFile,"utf8")!==originalTree)throw new Error("Opening/cancelling an edit changed the conversation.");
    for(const text of ['', 'x'.repeat(12001)])if(!await hooks.action('chat:edit',{botId:bot.id,entryId:target,text}).then(()=>false,()=>true))throw new Error('Invalid inline edit was accepted.');
    await win.webContents.executeJavaScript(clickEdit);await wait("editor reopened","document.querySelector('.query-edit-input')?.value==='Revise this particular query.'");
    await win.webContents.executeJavaScript("document.querySelector('.query-edit-input').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
    await check("Escape cancels inline","!document.querySelector('.query-editor')&&document.querySelectorAll('.message.user').length===3");
    await win.webContents.executeJavaScript(clickEdit);await wait("edit before send","document.querySelector('.query-edit-input')?.value==='Revise this particular query.'");

    await win.webContents.executeJavaScript("window.__historyReply=document.querySelector('.message.assistant')");
    let current=host;const appendCurrent=(message:Item)=>{const id=current.session.sessionManager.appendMessage(message);current.session.agent.state.messages=current.session.sessionManager.buildSessionContext().messages;return id;};
    const nativePrompt=current.session.prompt,calls:string[]=[];let complete=()=>{},beganEdit=()=>{};
    const response=new Promise<void>(resolve=>{complete=resolve;}),beganResponse=new Promise<void>(resolve=>{beganEdit=resolve;});
    current.session.prompt=async text=>{calls.push(text);if(text==='Queued work after edit')return;appendCurrent({role:'user',content:text,timestamp:Date.now()});beganEdit();await response;appendCurrent(assistant('Updated reply.',Date.now()+1));};
    let queued:Promise<string>|undefined;
    try{
      await win.webContents.executeJavaScript("(()=>{const input=document.querySelector('.query-edit-input');input.value='Updated query.';input.dispatchEvent(new Event('input'));input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true}));})()");
      await beganResponse;queued=engine.run(bot.id,'Queued work after edit');await emit();
      await check("edit accepted once","!document.querySelector('.query-editor')&&document.querySelectorAll('.message.user').length===2&&document.getElementById('transcript').textContent.includes('Updated query.')&&!document.getElementById('transcript').textContent.includes('Remove this')&&document.getElementById('message').value==='Keep this separate composer draft.'");
      if(calls.length!==1||calls[0]!=='Updated query.')throw new Error('Edited query was duplicated or overtaken by queued work.');
      complete();await queued;await emit();
      await wait("edited response regenerated","document.getElementById('transcript').textContent.includes('Updated reply.')&&!document.getElementById('clear-chat').disabled");
      if(calls.join('|')!=='Updated query.|Queued work after edit')throw new Error('Edit queue ordering changed.');
    }finally{complete();await queued;current.session.prompt=nativePrompt;}
    await check("earlier reply stable","window.__historyReply===document.querySelector('.message.assistant')");unchanged();
    engine.resetBot(bot.id);const reopened=await engine.getHost(bot.id);await emit();
    if(reopened.session.messages.some(message=>message.role==='user'&&message.timestamp===at+2))throw new Error('Old query returned after reopening.');
    await check("edited history survives reopen","document.querySelectorAll('.message.user').length===2&&document.getElementById('transcript').textContent.includes('Updated query.')&&!document.getElementById('transcript').textContent.includes('Remove this')");
    current=reopened;
    await win.webContents.executeJavaScript("window.__historyReply=document.querySelector('.message.assistant');window.__historyText=document.getElementById('transcript').textContent");
    const statsBefore = engine.snapshot().views.find(view => view.bot.id === bot.id)!.usage!;
    const nativeSummary = Reflect.get(engine, 'summarizeSnapshot') as typeof compactSnapshot;
    const beforeSession = current.session, nativeStats = beforeSession.getSessionStats, beforePrompt = beforeSession.prompt;
    const thresholdTokens = compactionSettings(store.data.compaction).thresholdTokens;
    let finishSummary = () => {};
    const summary: typeof compactSnapshot = async (_source, entries) => {
      await new Promise<void>(resolve => { finishSummary = resolve; });
      const tail = [...entries].reverse().find(entry => entry.type === 'message' && entry.message.role === 'user')!;
      return { summary: 'Offline summary; never show its body.', firstKeptEntryId: tail.id, tokensBefore: thresholdTokens,
        usage: { ...assistant('',Date.now()).usage, cost:{input:.004,output:.001,cacheRead:0,cacheWrite:0,total:.005} } };
    };
    Reflect.set(engine, 'summarizeSnapshot', summary);
    beforeSession.prompt = async () => {};
    beforeSession.getSessionStats = () => ({ ...nativeStats.call(beforeSession), contextUsage: { ...nativeStats.call(beforeSession).contextUsage!, tokens:thresholdTokens } });
    try {
      await engine.run(bot.id, 'Offline automatic threshold fixture'); await emit();
      beforeSession.getSessionStats = nativeStats; beforeSession.prompt = beforePrompt;
      await check('background compaction in header, messaging available', "!document.getElementById('compact-chat')&&!document.getElementById('compaction-notice').classList.contains('hidden')&&document.getElementById('compaction-notice').textContent==='Tidying things up..'&&document.getElementById('compaction-notice').closest('.chat-head')&&document.getElementById('compaction-notice').getAttribute('role')==='status'&&!document.getElementById('send').classList.contains('hidden')&&!document.getElementById('send').disabled&&!document.querySelector('.working-label')&&document.getElementById('transcript').textContent.includes('Keep this earlier reply.')");
      finishSummary();
      await wait('background compaction completed quietly', "document.getElementById('compaction-notice').classList.contains('hidden')&&!document.querySelector('.compaction-divider')&&[...document.querySelectorAll('.query-edit')].every(button=>button.classList.contains('hidden'))");
      await check("history retained", "window.__historyReply===document.querySelector('.message.assistant')&&document.querySelectorAll('.message.user').length===2&&document.getElementById('transcript').textContent.includes('Keep this earlier request.')&&document.getElementById('transcript').textContent.includes('Updated reply.')&&!document.getElementById('transcript').textContent.includes('Offline summary')");
      const statsAfter=engine.snapshot().views.find(view=>view.bot.id===bot.id)!.usage!;
      if(!(statsAfter.contextTokens!<statsBefore.contextTokens!)||!(statsAfter.cost>statsBefore.cost)||!statsAfter.contextEstimated)throw new Error("Context did not shrink independently of cumulative price.");
      await win.webContents.executeJavaScript("document.getElementById('more-options').click()");
      await check("Context and cumulative Price",`[...document.querySelectorAll('#session-stats dt')].map(node=>node.textContent).join(',')==='Context,Price'&&document.getElementById('context-tokens').textContent===${JSON.stringify(`≈ ${statsAfter.contextTokens!.toLocaleString()} tokens`)}&&document.getElementById('context-tokens').dataset.estimated==='true'&&document.getElementById('session-cost').textContent===${JSON.stringify(`$${statsAfter.cost.toFixed(3)}`)}`);
      await hooks.shot("chat-compacted");await win.webContents.executeJavaScript("document.getElementById('more-options').click()");unchanged();
    } finally { Reflect.set(engine, 'summarizeSnapshot', nativeSummary); beforeSession.getSessionStats = nativeStats; beforeSession.prompt = beforePrompt; finishSummary(); }
    engine.resetBot(bot.id); const compacted = await engine.getHost(bot.id); await emit();
    await check("compaction survives reopen", "!document.querySelector('.compaction-divider')&&document.querySelectorAll('.message.user').length===2&&!document.getElementById('compact-chat')&&document.getElementById('clear-chat').classList.contains('hidden')&&[...document.querySelectorAll('.query-edit')].every(button=>button.disabled&&button.classList.contains('hidden'))");
    const reopenedStats=engine.snapshot().views.find(view=>view.bot.id===bot.id)!.usage!;
    if(reopenedStats.cost!==bot.usage?.cost||!reopenedStats.contextEstimated)throw new Error("Compacted Context/Price did not survive reopening.");
    if(!bot.transcript||existsSync(oldFile)||!existsSync(bot.transcript.file))throw new Error('Compaction did not retire the raw session into a lean transcript/checkpoint.');
    await win.webContents.executeJavaScript("document.getElementById('clear-chat').click()");
    await check('no ordinary Clear dialog',"document.getElementById('modal').classList.contains('hidden')");
    if(!await engine.clear(bot.id).then(()=>false,()=>true))throw new Error('Ordinary Clear still works through the backend.');
    for(const message of engine.snapshot().views.find(view=>view.bot.id===bot.id)!.messages.filter(message=>message.role==='user')){
      if(!message.readOnly||!await engine.undo(bot.id,message.id!).then(()=>false,()=>true))throw new Error('Archived query was editable.');
    }
    const next=compacted.session.sessionManager.appendMessage({role:'user',content:'New unsealed query.',timestamp:Date.now()+20});compacted.session.sessionManager.appendMessage(assistant('New unsealed reply.',Date.now()+21));compacted.session.refreshContext();await emit();
    await check('new queries stay editable',`[...document.querySelectorAll('.query-edit')].filter(button=>!button.classList.contains('hidden')).length===1&&!document.querySelector('.query-edit[data-entry-id=${JSON.stringify(next)}]').disabled`);
    await engine.undo(bot.id,next);await emit();
    if(!compacted.session.messages.some(message=>message.role==='compactionSummary'))throw new Error('New-query undo discarded the summary.');
    await check('continuous archived transcript after undo',"document.querySelectorAll('.message.user').length===2&&!document.querySelector('.compaction-divider')&&!document.getElementById('transcript').textContent.includes('New unsealed reply.')&&document.getElementById('transcript').textContent.includes('Keep this earlier reply.')");
    unchanged();const scrolling=await historySendUiSmoke(engine,win,bot.id,hooks);
    unchanged();return { undo: true, compaction: true, clearRemoved: true, sessionControls: true,...scrolling };
  } finally {
    console.log('PIKINS_HISTORY_CHECK','retire fixture');engine.stop(bot.id);await engine.prepareBotDeletion(bot.id);console.log('PIKINS_HISTORY_CHECK','retired fixture'); engine.forgetBot(bot.id); store.data.routines = store.data.routines.filter(item => item.botId !== bot.id);
    store.data.bots = store.data.bots.filter(item => item.id !== bot.id); store.data.activeBotId = activeId; await store.save();
    console.log('PIKINS_HISTORY_CHECK','restore selection');await hooks.action("activate", { botId: activeId }); await emit();console.log('PIKINS_HISTORY_CHECK','fixture cleanup complete');
    engine.onChange = previousChange;
  }
}
