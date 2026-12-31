import type { BrowserWindow } from "electron";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import type { Engine } from "../agents/engine.js";
import type { AppView, QnaQuestion } from "../../shared/contracts/ipc.js";

type Item = Parameters<AgentSession["sessionManager"]["appendMessage"]>[0];
const delay = () => new Promise(resolve => setTimeout(resolve, 120));
const assistant = (text: string, timestamp: number, stopReason: "pending" | "toolUse" | "stop" = "stop"): Extract<Item, { role: "assistant" }> => ({
  role: "assistant", content: [{ type: "text", text }], timestamp, stopReason, api: "openai-completions", provider: "openai", model: "ui-fixture",
  usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
});

export async function questionUiSmoke(engine: Engine, win: BrowserWindow, chiefId: string, workerId: string, hooks: {
  publish: (view: AppView) => void; action: (name: string, payload: unknown) => Promise<unknown>; shot: (name: string) => Promise<void>;
}): Promise<{ completedReplies: boolean; replyArrival: boolean; qna: boolean }> {
  const host = await engine.getHost(chiefId), worker = await engine.getHost(workerId), prior = [...host.session.messages], workerPrior = [...worker.session.messages];
  const priorLeaf = host.session.sessionManager.getLeafId();
  const append = (message: Item) => { host.session.sessionManager.appendMessage(message); host.session.agent.state.messages.push(message); };
  const check = async (script: string): Promise<boolean> => {
    try { return await win.webContents.executeJavaScript(script); }
    catch (error) { console.error('PIKINS_QUESTION_CHECK_FAILED', script.slice(0, 180), error instanceof Error ? error.message : String(error)); throw error; }
  };
  let draft:Item|undefined;
  const setDraft = (message?: Item) => {
    const emit=Reflect.get(host.session,'_emit') as (event:unknown)=>void;
    if(message)emit.call(host.session,{type:draft?'message_update':'message_start',message,assistantMessageEvent:{type:'text_delta',delta:''}});
    else if(draft)emit.call(host.session,{type:'message_end',message:{...draft,stopReason:'stop'}});
    draft=message;Object.assign(host.session.agent.state,{streamingMessage:message});
  };
  const emit = async (busy = false) => {
    await engine.ensureHistory(engine.snapshot().data.activeBotId);
    const view = engine.snapshot(); for (const item of view.views) item.busy ||= busy && item.bot.id === chiefId || !!item.qna?.length;
    hooks.publish(view); await delay();
  };
  const result = { completedReplies: true, replyArrival: true, qna: true }, at = Date.now();
  let permission: Promise<boolean> | undefined, permissionId: string | undefined;
  try {
    await hooks.action("activate", { botId: chiefId });
    await win.webContents.executeJavaScript("if(!document.getElementById('sidepanel').classList.contains('hidden'))document.getElementById('hide-panel').click()");
    await emit();
    append({ role: "user", content: "Explain xyz.file.", timestamp: at });
    setDraft(assistant("Let me check what xyz.file does.", at + 1, "pending"));
    result.completedReplies &&= engine.snapshot().views.find(view => view.bot.id === chiefId)!.draft?.text==='Let me check what xyz.file does.';
    await emit(true);
    result.completedReplies &&= await check("(()=>{const node=document.querySelector('.message.assistant'),text=node?.querySelector('.response-content').textContent;window.__completeMessage=node;return !!node&&text?.trim()==='Let me check what xyz.file does.'&&node.querySelector('.bubble').getAttribute('aria-busy')==='true'&&!!document.querySelector('.working')})()");
    result.replyArrival &&= await check("(()=>{const node=window.__completeMessage;return node.dataset.arrival==='new'&&getComputedStyle(node).animationName==='reply-arrive'&&parseFloat(getComputedStyle(node).animationDuration)>=.3})()");
    append(assistant("Let me check what xyz.file does.", at + 1, "toolUse"));setDraft();
    await emit(true);
    result.completedReplies &&= await check("window.__completeMessage===document.querySelector('.message.assistant')&&window.__completeMessage.textContent.trim()==='Let me check what xyz.file does.'&&!!document.querySelector('.working')");
    setDraft(assistant("The file handles request routing.", at + 2, "pending"));
    await emit(true);
    result.completedReplies &&= await check("window.__completeMessage===document.querySelector('.message.assistant')&&document.querySelectorAll('.message.assistant').length===2&&[...document.querySelectorAll('.message.assistant')].at(-1).textContent.length>0");
    append(assistant("The file handles request routing.", at + 2));setDraft();
    await emit();
    result.completedReplies &&= await check("document.getElementById('transcript').textContent.includes('The file handles request routing.')");
    await hooks.action("activate", { botId: workerId }); await emit(); await hooks.action("activate", { botId: chiefId }); await emit();
    result.replyArrival &&= await check("[...document.querySelectorAll('.message.assistant')].every(node=>!node.classList.contains('reply-arrive')&&getComputedStyle(node).animationName==='none')");

    const questions: QnaQuestion[] = [
      { id: "scope", label: "Scope", prompt: "How broad should this change be?", options: [{ value: "small", label: "Focused change", description: "Only the requested file and its tests." }, { value: "large", label: "Wider refactor", description: "Clean up the surrounding module too." }], recommended: "small" },
      { id: "checks", label: "Checks", prompt: "Which checks should I run?", multiple: true, allowOther: false, options: [{ value: "unit", label: "Unit tests", description: "Check individual functions." }, { value: "ui", label: "UI smoke", description: "Check the desktop experience." }] },
      { id: "notes", label: "Notes", prompt: "How should I report the result?", options: [{ value: "brief", label: "Brief summary" }, { value: "detail", label: "Detailed walkthrough" }] },
    ];
    const tool = host.session.agent.state.tools.find(item => item.name === "qna")!, workerTool = worker.session.agent.state.tools.find(item => item.name === "qna")!;
    result.qna &&= !!tool && !!workerTool;
    const execution = tool.execute("qna-ui-first", { questions }, new AbortController().signal);
    await delay(); await emit();
    result.qna &&= await check("(()=>{const card=document.querySelector('.qna-card[data-status=pending]'),tabs=[...card.querySelectorAll('[role=tab]')];return tabs.map(tab=>tab.textContent).join(',')==='Scope,Checks,Notes,Confirm'&&tabs[0].getAttribute('aria-selected')==='true'&&card.querySelector('.qna-recommended').textContent==='Recommended'&&getComputedStyle(card.querySelector('.qna-tabs')).flexWrap==='nowrap'&&card.querySelector('input').type==='radio'&&document.querySelector('.working-label').textContent==='Answers needed'})()");
    await win.webContents.executeJavaScript("(()=>{const c=document.querySelector('.qna-card[data-status=pending]'),tabs=c.querySelectorAll('[role=tab]');tabs[3].click();window.__incompleteDisabled=c.querySelector('.qna-navigation .primary').disabled;tabs[3].dispatchEvent(new KeyboardEvent('keydown',{key:'Home',bubbles:true}));c.querySelector('input[data-value=small]').click();tabs[0].dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));c.querySelector('input[data-value=unit]').click();c.querySelector('input[data-value=ui]').click();tabs[2].click();c.querySelectorAll('input[data-custom]')[1].click();const custom=c.querySelectorAll('textarea')[1];custom.value='Keep it concrete. Include test results.';custom.dispatchEvent(new Event('input'));custom.setSelectionRange(4,8);window.__qnaInput=custom;window.__qnaCard=c})()");
    await emit();
    result.qna &&= await check("window.__incompleteDisabled&&window.__qnaInput===document.querySelectorAll('.qna-card textarea')[1]&&window.__qnaInput.value==='Keep it concrete. Include test results.'&&window.__qnaInput.selectionStart===4&&document.querySelector('.qna-status').textContent==='3 of 3 answered'&&document.querySelectorAll('.qna-tab.answered').length===3");
    await hooks.shot("qna-questions");

    await hooks.action("activate", { botId: workerId });
    const workerExecution = workerTool.execute("qna-ui-first", { questions: [{ ...questions[0], label: "Worker" }] }, new AbortController().signal);
    await delay(); await emit();
    result.qna &&= await check("document.querySelector('.qna-tab').textContent==='Worker'&&document.querySelector('.qna-status').textContent==='0 of 1 answered'&&[...document.querySelectorAll('.bot-row')].find(row=>row.textContent.includes('Chief')).querySelector('.bot-signal').classList.contains('needs-action')");
    await win.webContents.executeJavaScript("document.querySelector('.qna-card[data-status=pending] .qna-footer .text-button').click()");
    const workerResult = await workerExecution;
    result.qna &&= (workerResult.details as { qna: { status: string } }).qna.status === "cancelled";
    await hooks.action("activate", { botId: chiefId }); await emit();
    result.qna &&= await check("window.__qnaCard===document.querySelector('.qna-card[data-status=pending]')&&window.__qnaInput.value==='Keep it concrete. Include test results.'&&document.querySelectorAll('input[type=checkbox]:checked').length===2");
    result.qna &&= await hooks.action("qna:respond", { botId: workerId, id: "qna-ui-first", answers: [] }).then(() => false, () => true);
    result.qna &&= await hooks.action("qna:respond", { botId: chiefId, id: "qna-ui-first", answers: [] }).then(() => false, () => true);
    permission = engine.approvals.request(chiefId, "qna-ui-permission", "Separate approval must remain pending.");
    for(let i=0;i<50&&engine.approvals.hasPendingAdmission(chiefId);i++)await delay();
    permissionId = engine.snapshot().data.approvals.find(item => item.tool === "qna-ui-permission" && item.status === "pending")?.id;
    await emit();
    await win.webContents.executeJavaScript("document.querySelector('.qna-card[data-status=pending] [role=tab]:last-child').click()");
    result.qna &&= await check("!document.querySelector('.qna-navigation .primary').disabled&&document.querySelector('.qna-pane:not(.hidden)').textContent.includes('Unit tests · UI smoke')&&document.querySelector('.qna-pane:not(.hidden)').textContent.includes('Keep it concrete. Include test results.')");
    await hooks.shot("qna-confirm");
    const [width, height] = win.getSize(); win.setSize(900, 590); await delay();
    result.qna &&= await check("(()=>{const card=document.querySelector('.qna-card[data-status=pending]'),tabs=card.querySelector('.qna-tabs'),footer=card.querySelector('.qna-footer');return card.scrollWidth<=card.clientWidth&&Math.abs(tabs.firstElementChild.getBoundingClientRect().y-tabs.lastElementChild.getBoundingClientRect().y)<1&&footer.querySelector('.primary').getBoundingClientRect().width>80})()");
    win.setSize(width, height); await delay();
    await win.webContents.executeJavaScript("document.querySelector('.qna-card[data-status=pending] .qna-navigation .primary').click()");
    const toolResult = await execution, batch = (toolResult.details as { qna: { answers: Array<{ values: string[]; custom?: string }> } }).qna;
    result.qna &&= batch.answers[0]!.values[0] === "small" && batch.answers[1]!.values.length === 2 && batch.answers[2]!.custom === "Keep it concrete. Include test results.";
    result.qna &&= engine.snapshot().data.approvals.find(item => item.id === permissionId)?.status === "pending";
    append({ role: "toolResult", toolCallId: "qna-ui-first", toolName: "qna", ...toolResult, isError: false, timestamp: at + 3 });
    await emit();
    result.qna &&= await check("document.querySelector('.qna-card[data-status=answered] summary').textContent==='Answers sent · 3 questions'&&!document.querySelector('.qna-card[data-status=pending]')");
    const next = tool.execute("qna-ui-second", { questions: [questions[0]] }, new AbortController().signal); await delay(); await emit();
    result.qna &&= await check("document.querySelectorAll('.qna-card').length===2&&document.querySelector('.qna-card[data-status=pending]').dataset.qnaId==='qna-ui-second'");
    await hooks.action("chat:stop", { botId: chiefId });
    result.qna &&= (await next).details.qna.status === "cancelled" && engine.qna.pendingFor(chiefId).length === 0;
    await emit(); result.qna &&= await check("!document.querySelector('.qna-card[data-status=pending]')");
  } finally {
    engine.qna.cancelBot(chiefId); engine.qna.cancelBot(workerId);
    if (permissionId) await engine.approvals.respond(permissionId, false); await permission;
    setDraft();if(priorLeaf)host.session.sessionManager.branch(priorLeaf);else host.session.sessionManager.resetLeaf();
    host.session.sessionManager.appendCustomEntry("pikins.smoke.restore");
    host.session.agent.state.messages = prior; worker.session.agent.state.messages = workerPrior;
    await hooks.action("activate", { botId: chiefId }); await emit();
  }
  return result;
}
