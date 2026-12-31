import type { BrowserWindow } from "electron";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import type { AppView } from "../../shared/contracts/ipc.js";
import type { Engine } from "../agents/engine.js";
import { createBot, type Store } from "../storage/store.js";
import { PEER_REQUEST } from "../agents/collaboration.js";

type Item = Parameters<AgentSession["sessionManager"]["appendMessage"]>[0];
type Assistant = Extract<Item, { role: "assistant" }>;
const delay = () => new Promise(resolve => setTimeout(resolve, 100));
const answer = (text: string): Assistant => ({ role: "assistant", content: text ? [{ type: "text", text }] : [], timestamp: Date.now(), stopReason: "stop", api: "openai-completions", provider: "openai", model: "gpt-4o-mini", usage: { input: 200, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 220, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
function content(item: AgentSession["messages"][number] | undefined): string { return item && "content" in item ? typeof item.content === "string" ? item.content : item.content.filter(part => part.type === "text").map(part => "text" in part ? part.text : "").join("\n") : ""; }
function tool(recipient: string, question: string): Assistant { return { ...answer(""), stopReason: "toolUse", content: [{ type: "toolCall", id: `peer-${crypto.randomUUID()}`, name: "ask_bot", arguments: { recipient, question } }] }; }
function latestUser(session: AgentSession): string { return content([...session.messages].reverse().find(item => item.role === "user")); }
function peerTurn(session: AgentSession): { question: string; results: number } {
  const index = session.messages.map(item => item.role === "custom" && item.customType === PEER_REQUEST).lastIndexOf(true);
  return { question: content(session.messages[index]), results: session.messages.slice(index).filter(item => item.role === "toolResult" && item.toolName === "ask_bot").length };
}
function stream(session: AgentSession, choose: (signal?: AbortSignal) => Assistant | Promise<Assistant>): void {
  session.agent.streamFunction = async (model, _context, options) => {
    const message = { ...await choose(options?.signal), api: model.api, provider: model.provider, model: model.id };
    return { async *[Symbol.asyncIterator]() { yield { type: "done" as const, reason: message.stopReason, message }; }, async result() { return message; } } as unknown as Awaited<ReturnType<AgentSession["agent"]["streamFunction"]>>;
  };
}

export async function collaborationUiSmoke(engine: Engine, store: Store, win: BrowserWindow, hooks: {
  publish: (view: AppView) => void; action: (name: string, payload: unknown) => Promise<unknown>; shot: (name: string) => Promise<void>;
}): Promise<{ peerCommunication: boolean; mentions: boolean; collaborationHistory: boolean; collaborationStop: boolean }> {
  const activeId = store.data.activeBotId, writer = createBot("Writer", "#ad91e5"), pdf = createBot("PDF Bot", "#d5b977"), researcher = createBot("Researcher", "#6ba2bc");
  const fixtures = [writer, pdf, researcher]; for (const bot of fixtures) { bot.modelKey = "openai/gpt-4o-mini"; store.data.bots.push(bot); } await store.save();
  const runtime = engine.getRuntime()!; await runtime.setRuntimeApiKey("openai", "offline-collaboration-fixture");
  await engine.refreshModels(false,false,['openai']);
  const model = runtime.getModel("openai", "gpt-4o-mini"); if (!model) throw new Error("Offline model fixture missing.");
  const emit = async () => { await engine.ensureHistory(store.data.activeBotId);hooks.publish(engine.snapshot()); await delay(); };
  const check = async (name: string, script: string) => {
    try { if (!await win.webContents.executeJavaScript(script)) throw new Error(`Collaboration UI check failed: ${name}`); }
    catch (error) { console.error("PIKINS_COLLABORATION_CHECK_FAILED", name); throw error; }
  };
  const wait = async (name: string, script: string) => { for (let i = 0; i < 50; i++) { if (await win.webContents.executeJavaScript(script)) return; await emit(); } await check(name, script); };
  let releasePdf = () => {}, beganPdf = () => {};
  const gate = new Promise<void>(resolve => { releasePdf = resolve; }), began = new Promise<void>(resolve => { beganPdf = resolve; });
  let work: Promise<string> | undefined;
  try {
    const hosts = await Promise.all(fixtures.map(bot => engine.getHost(bot.id)));
    for (const host of hosts) await host.session.setModel(model);
    let writing = hosts[0]!, specialist = hosts[1]!, research = hosts[2]!;
    const append = (session: AgentSession, message: Item) => { const id = session.sessionManager.appendMessage(message); session.agent.state.messages = session.sessionManager.buildSessionContext().messages; return id; };
    append(writing.session, { role: "user", content: "Keep drafts short and cite page numbers.", timestamp: Date.now() - 3000 }); append(writing.session, answer("Earlier notes kept."));
    append(specialist.session, { role: "user", content: "DOCUMENT KNOWLEDGE: the rebate threshold is $40, page 8. This document was reviewed once.", timestamp: Date.now() - 2000 }); append(specialist.session, answer("Document knowledge retained."));
    const knowledgeBefore = specialist.session.messages.filter(item => item.role === "user").length;
    let writerCalls = 0, pdfCalls = 0, hasKnowledge = true;
    stream(research.session, () => answer("The citation is verified: page 8."));
    stream(specialist.session, async () => {
      pdfCalls++; hasKnowledge &&= specialist.session.messages.some(item => content(item).includes("DOCUMENT KNOWLEDGE"));
      const { question, results } = peerTurn(specialist.session);
      if (pdfCalls === 1) { beganPdf(); await gate; }
      if (question.includes("threshold") && !results) return tool("@researcher", "Verify the page 8 citation.");
      return answer(question.includes("threshold") ? "The rebate threshold is $40 (page 8), verified with @researcher." : "The supporting citation is page 8.");
    });
    const writerStream = () => {
      writerCalls++; const question = latestUser(writing.session);
      const index = writing.session.messages.map(item => item.role === "user").lastIndexOf(true), results = writing.session.messages.slice(index).filter(item => item.role === "toolResult" && item.toolName === "ask_bot").length;
      if (question.startsWith("Draft")) return results === 0 ? tool("@pdf-bot", "What is the rebate threshold?") : results === 1 ? tool("@pdf-bot", "Which page supports the rebate?") : answer("@pdf-bot found the $40 threshold on page 8; @researcher verified the citation. I used those details in the draft.");
      if (question === "Queue fixture") return results === 0 ? tool("@pdf-bot", "Queue-only request") : answer("Queued request finished.");
      if (question === "Stop fixture") return results === 0 ? tool("@pdf-bot", "Stop an active related request") : answer("Stopped request finished.");
      return answer("A fresh edited reply, without another teammate request.");
    };
    stream(writing.session, writerStream);
    await hooks.action("activate", { botId: writer.id }); await emit();
    await win.webContents.executeJavaScript("if(!document.getElementById('sidepanel').classList.contains('hidden'))document.getElementById('hide-panel').click();(()=>{const input=document.getElementById('message');input.focus();input.value='Ask @pd';input.setSelectionRange(7,7);input.dispatchEvent(new Event('input'))})()");
    await check("avatar suggestions", `document.querySelector('.mention-menu:not([hidden]) .mention-option[data-bot-id="${pdf.id}"] .avatar')&&document.querySelector('.mention-menu').textContent.includes('@pdf-bot')`);
    await hooks.shot("bot-mention-suggestions");
    await win.webContents.executeJavaScript("document.getElementById('message').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))");
    await check("Enter chooses instead of sending", "document.getElementById('message').value==='Ask @pdf-bot '&&!document.querySelector('.mention-menu:not([hidden])')");
    if (writerCalls) throw new Error("Selecting a mention submitted the message.");
    await win.webContents.executeJavaScript("(()=>{const input=document.getElementById('message');input.value='@pd';input.setSelectionRange(3,3);input.dispatchEvent(new Event('input'));input.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));input.dispatchEvent(new KeyboardEvent('keyup',{key:'Escape',bubbles:true}))})()");
    await emit(); await check("Escape dismisses suggestions", "!document.querySelector('.mention-menu:not([hidden])')");
    await win.webContents.executeJavaScript("document.getElementById('message').value='Separate draft retained.'");
    work = engine.run(writer.id, "Draft a paragraph using @pdf-bot's existing knowledge."); await began; await store.flush();await emit();
    await wait("quiet attributed working thread", `document.querySelector('.collaboration-thread[data-status=running]')&&document.querySelector('.collaboration-thread .bot-mention[data-bot-id="${pdf.id}"] .avatar')&&!document.querySelector('.collaboration-details').open&&!document.getElementById('transcript').textContent.includes('Message from @')`);
    releasePdf(); const result = await work; await emit();
    if (!result.includes("$40") || !hasKnowledge || specialist.session.messages.filter(item => item.role === "user").length !== knowledgeBefore) throw new Error("Peer communication lost the specialist's existing knowledge.");
    const exchanges = store.data.handoffs.filter(item => item.fromId === writer.id || item.fromId === pdf.id && item.toId === researcher.id);
    if (exchanges.length !== 3 || exchanges.some(item => item.status !== "done" || !item.fromEntryId || !item.toEntryId)) throw new Error("Nested exchange anchors/results were not saved.");
    await check("inline names, avatars and grouped follow-ups", `document.querySelectorAll('.collaboration-thread').length===1&&document.querySelector('.collaboration-details summary').textContent.includes('2 requests')&&document.querySelector('.message.assistant .bot-mention[data-bot-id="${pdf.id}"] .avatar')&&document.querySelector('.message.user .bot-mention[data-bot-id="${pdf.id}"] .avatar')&&document.getElementById('message').value==='Separate draft retained.'`);
    await hooks.shot("bot-collaboration-summary");
    await win.webContents.executeJavaScript("document.querySelector('.collaboration-details').open=true"); await emit();
    await check("expand actual request/replies only", "document.querySelector('.collaboration-details').open&&document.querySelectorAll('.collaboration-message').length===4&&!document.getElementById('transcript').textContent.includes('delegate to ONE')&&!document.getElementById('transcript').textContent.includes('Reply with the answer')");
    await hooks.shot("bot-collaboration-inline");
    await hooks.action("activate", { botId: pdf.id }); await emit();
    await check("incoming thread, not user impersonation", "document.querySelectorAll('.message.user').length===1&&document.querySelector('.collaboration-thread')&&!document.getElementById('transcript').textContent.includes('Message from @')");
    if (engine.snapshot().views.find(view => view.bot.id === pdf.id)?.unreadCollaboration) throw new Error("Incoming exchange wasn't marked read.");
    await hooks.action("activate", { botId: writer.id }); await emit();
    await win.webContents.executeJavaScript("[...document.querySelectorAll('.query-edit')].at(-1).click()");
    await wait("inline query editor ready", "document.querySelector('.query-edit-input')?.value.startsWith('Draft')");
    await win.webContents.executeJavaScript("(()=>{const input=document.querySelector('.query-edit-input');input.focus();input.value='Edit with @pd';input.setSelectionRange(13,13);input.dispatchEvent(new Event('input'))})()");
    await check("inline editor autocomplete", "document.querySelector('.mention-menu:not([hidden]) .mention-option .avatar')&&document.querySelector('.query-edit-input').getAttribute('aria-expanded')==='true'");
    await win.webContents.executeJavaScript("document.querySelector('.query-edit-input').dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',bubbles:true}))");
    await check("Tab picks in inline editor", "document.querySelector('.query-edit-input').value==='Edit with @pdf-bot '");
    await win.webContents.executeJavaScript("document.querySelector('.query-edit-cancel').click()");

    let releaseBlocker = () => {}, beganBlocker = () => {};
    const blocked = new Promise<void>(resolve => { releaseBlocker = resolve; }), blocking = new Promise<void>(resolve => { beganBlocker = resolve; });
    const nativePrompt = specialist.session.prompt, nativeAbort = specialist.session.abort; let aborts = 0;
    specialist.session.prompt = async () => { beganBlocker(); await blocked; };
    specialist.session.abort = async () => { aborts++; await nativeAbort.call(specialist.session); };
    const unrelated = engine.run(pdf.id, "Unrelated blocker"); await blocking;
    try {
      work = engine.run(writer.id, "Queue fixture"); const stopped = work.then(() => false, () => true);
      for (let i = 0; i < 40 && store.data.handoffs.at(-1)?.status !== "pending"; i++) await delay();
      if (store.data.handoffs.at(-1)?.status !== "pending") throw new Error("Busy teammate request was not queued.");
      await emit(); await hooks.action("chat:stop", { botId: writer.id });
      if (!await stopped || aborts || store.data.handoffs.at(-1)?.status !== "cancelled") throw new Error("Stop affected an unrelated run or did not cancel the queued request.");
    } finally { releaseBlocker(); await unrelated; specialist.session.prompt = nativePrompt; specialist.session.abort = nativeAbort; }
    for (let i = 0; i < 20 && engine.isBusy(pdf.id); i++) await delay();

    let beganActive = () => {};const activeResponse = new Promise<void>(resolve => { beganActive = resolve; });
    const nativeStream = specialist.session.agent.streamFunction;
    stream(specialist.session, async signal => {
      beganActive();await new Promise<void>(resolve => { if (signal?.aborted) resolve();else signal?.addEventListener('abort', () => resolve(), { once: true }); });
      return { ...answer(''), stopReason: 'aborted', errorMessage: 'Stopped by the user.' };
    });
    try {
      work = engine.run(writer.id, 'Stop fixture');const stopped = work.then(() => false, () => true);await activeResponse;
      await hooks.action('chat:stop', { botId: writer.id });if (!await stopped) throw new Error('Stopped active collaboration returned success.');
      for (let i = 0; i < 30 && engine.isBusy(pdf.id); i++) await delay();
      if (engine.isBusy(pdf.id) || store.data.handoffs.at(-1)?.status !== 'cancelled') throw new Error('Related SDK run remained active after Stop.');
    } finally { specialist.session.agent.streamFunction = nativeStream; }
    const remoteHistory = JSON.stringify(specialist.session.messages);
    const nativeCompact = writing.session.compact;
    writing.session.compact = async () => {
      const tail = [...writing.session.sessionManager.getBranch()].reverse().find(entry => entry.type === "message" && entry.message.role === "user")!;
      writing.session.sessionManager.appendCompaction("PRIVATE TEAM SUMMARY", tail.id, 1000);
      writing.session.agent.state.messages = writing.session.sessionManager.buildSessionContext().messages;
      return { summary: "PRIVATE TEAM SUMMARY", firstKeptEntryId: tail.id, tokensBefore: 1000, estimatedTokensAfter: 100 };
    };
    try { await hooks.action("chat:compact", { botId: writer.id }); } finally { writing.session.compact = nativeCompact; }
    await emit(); await check("compact preserves attributed thread", "document.querySelector('.collaboration-thread')&&!document.querySelector('.compaction-divider')&&!document.getElementById('transcript').textContent.includes('PRIVATE TEAM SUMMARY')");
    await hooks.action("bot:update", { botId: pdf.id, name: "Document Analyst" }); await emit();
    if (pdf.handle !== "pdf-bot") throw new Error("Rename changed the stable handle.");
    await check("rename keeps linked identity", `document.querySelector('.message.assistant .bot-mention[data-bot-id="${pdf.id}"]').textContent.includes('Document Analyst')`);
    engine.resetBot(writer.id); writing = await engine.getHost(writer.id); stream(writing.session, writerStream); await emit();
    await check("attribution survives reopening", "document.querySelector('.collaboration-thread')&&!document.getElementById('transcript').textContent.includes('Message from @')");
    const originalQuery = engine.snapshot().views.find(view => view.bot.id === writer.id)!.messages.find(message => message.role === "user" && message.text.startsWith("Draft"))!;
    if(!originalQuery.readOnly||!await engine.editQuery(writer.id,originalQuery.id!,"Must not edit sealed history").then(()=>false,()=>true))throw new Error('Archived collaboration query was editable.');
    const fresh=append(writing.session,{role:'user',content:'New unsealed caller query',timestamp:Date.now()});append(writing.session,answer('Replace this unsealed reply'));
    const edited = await engine.editQuery(writer.id, fresh, "Fresh edited request."); await edited.run; await emit();
    await check("edit preserves archived caller exchanges", "!!document.querySelector('.collaboration-thread')&&document.getElementById('transcript').textContent.includes('A fresh edited reply')&&!document.getElementById('transcript').textContent.includes('Replace this unsealed reply')");
    if (JSON.stringify(specialist.session.messages) !== remoteHistory) throw new Error("Caller edit changed the specialist's knowledge.");
    if(!await hooks.action('chat:clear',{botId:writer.id}).then(()=>false,()=>true))throw new Error('Continuous caller conversation accepted Clear.');await emit();
    await check("continuous caller history", "!!document.querySelector('.collaboration-thread,.message.user,.message.assistant')&&document.getElementById('clear-chat').classList.contains('hidden')");
    await hooks.action("activate", { botId: pdf.id }); specialist = await engine.getHost(pdf.id); await emit();
    await check("specialist retains incoming thread and knowledge", "document.querySelector('.collaboration-thread')&&document.getElementById('transcript').textContent.includes('DOCUMENT KNOWLEDGE')");
    await hooks.action("bot:delete", { botId: researcher.id }); await emit();
    await check("removed teammate keeps a non-navigable avatar identity", `document.querySelector('.collaboration-thread span.bot-mention[data-bot-id="${researcher.id}"] .avatar')&&!document.querySelector('.collaboration-thread button.bot-mention[data-bot-id="${researcher.id}"]')`);
    return { peerCommunication: true, mentions: true, collaborationHistory: true, collaborationStop: true };
  } finally {
    releasePdf(); await work?.catch(() => {});
    for (const bot of fixtures) { engine.stop(bot.id);await engine.prepareBotDeletion(bot.id); engine.forgetBot(bot.id); }
    store.data.bots = store.data.bots.filter(bot => !fixtures.some(item => item.id === bot.id)); store.data.activeBotId = activeId; await store.save();
    await hooks.action("activate", { botId: activeId }); await emit();
  }
}
