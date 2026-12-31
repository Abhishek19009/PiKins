import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createAgentSession, createAgentSessionRuntime, createExtensionRuntime, defineTool, ModelRuntime, SessionManager, SettingsManager } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import { transcriptMessages } from '../dist/main/chat/messages.js';
import { undoQuery, restoreQuery, queryDraft, prepareQueryEdit } from '../dist/main/chat/chat-session.js';
import { Store, createBot, closeStores, profileText, writeProfile, settleProfiles, blockWrites, unblockWrites } from './profile-fixture.mjs';
import { coreSystemPrompt, appendedSystemPrompt } from '../dist/main/agents/system-prompt.js';
import { sessionUsage } from '../dist/main/chat/session-usage.js';
import { PEER_REQUEST, PEER_OUTGOING } from '../dist/main/agents/collaboration.js';

const user = (content, timestamp) => ({ role: 'user', content, timestamp });
const assistant = (text, timestamp, stopReason = 'stop') => ({
  role: 'assistant', content: [{ type: 'text', text }], timestamp, stopReason,
  api: 'openai-completions', provider: 'openai', model: 'gpt-4o-mini',
  usage: { input: 100, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 110, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
});
const rows = session => transcriptMessages(session).map(({ role, text }) => [role, text]);
async function fixture(fn, customTools = []) {
  const root = mkdtempSync(path.join(tmpdir(), 'pikins-session-test-'));
  let runtime;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('These session tests must never call a network provider.'); };
  try {
    const store = new Store(root), bot = store.bot(store.data.activeBotId);
    const agentDir = path.join(root, 'pi'); mkdirSync(agentDir);
    const modelRuntime = await ModelRuntime.create({ authPath: path.join(agentDir, 'auth.json'), modelsPath: path.join(agentDir, 'models.json') });
    await modelRuntime.setRuntimeApiKey('openai', 'offline-test-only');
    const model = modelRuntime.getModel('openai', 'gpt-4o-mini'); assert.ok(model);
    const resourceLoader = {
      getExtensions: () => ({ extensions: [], errors: [], runtime: createExtensionRuntime() }),
      getSkills: () => ({ skills: [], diagnostics: [] }), getPrompts: () => ({ prompts: [], diagnostics: [] }), getThemes: () => ({ themes: [], diagnostics: [] }),
      getAgentsFiles: () => ({ agentsFiles: [] }), getSystemPrompt: () => coreSystemPrompt(bot), getSystemPromptSource: () => undefined,
      getAppendSystemPrompt: () => appendedSystemPrompt(bot), getAppendSystemPromptSources: () => [], extendResources() {}, async reload() {},
    };
    const settingsManager = SettingsManager.inMemory({ compaction: { enabled: false, keepRecentTokens: 20 }, retry: { enabled: false } });
    runtime = await createAgentSessionRuntime(async target => ({
      ...await createAgentSession({ cwd: root, agentDir, modelRuntime, model, resourceLoader, settingsManager, sessionManager: target.sessionManager, sessionStartEvent: target.sessionStartEvent, noTools: 'builtin', customTools, tools: customTools.map(tool => tool.name) }),
      services: { cwd: root, agentDir, modelRuntime, resourceLoader, settingsManager, diagnostics: [] }, diagnostics: [],
    }), { cwd: root, agentDir, sessionManager: SessionManager.create(root, path.join(root, 'sessions')) });
    const append = message => { const id = runtime.session.sessionManager.appendMessage(message); runtime.session.agent.state.messages = runtime.session.sessionManager.buildSessionContext().messages; return id; };
    return await fn({ root, store, bot, runtime, session: runtime.session, append });
  } finally { if (runtime) await runtime.dispose(); globalThis.fetch = originalFetch; await closeStores(root);rmSync(root, { recursive: true, force: true }); }
}

function summaryStream(session, text = 'A concise summary of the earlier work.', usage) {
  session.agent.streamFunction = (model) => {
    const message = { ...assistant(text, Date.now()), ...(usage ? { usage } : {}), api: model.api, provider: model.provider, model: model.id };
    return { async *[Symbol.asyncIterator]() { yield { type: 'done', reason: 'stop', message }; }, async result() { return message; } };
  };
}

test('native compaction shrinks model context, retains the full UI branch and stable query IDs across reopen', () => fixture(async ({ session, append }) => {
  const first = append(user('First request. '.repeat(120), 1)); append(assistant('First response. '.repeat(120), 2));
  const second = append(user('Next request', 3)); append(assistant('Next response', 4));
  const before = rows(session); summaryStream(session, 'PRIVATE SUMMARY MUST NOT BE DISPLAYED');
  await session.compact();
  assert.deepEqual(rows(session), [...before, ['compaction', 'Chat is compacted']]);
  assert.ok(session.messages.some(message => message.role === 'compactionSummary'));
  assert.ok(!session.messages.some(message => message.role === 'user' && message.timestamp === 1));
  assert.deepEqual(transcriptMessages(session).filter(message => message.role === 'user').map(message => message.id), [first, second]);
  assert.ok(!JSON.stringify(transcriptMessages(session)).includes('PRIVATE SUMMARY'));
  const reopened = { sessionManager: SessionManager.open(session.sessionFile) };
  assert.deepEqual(transcriptMessages(reopened), transcriptMessages(session));
}));

test('current context drops while native price stays cumulative over multiple compactions and reopen', () => fixture(async ({ runtime, session, append }) => {
  const paid = (text, time, tokens, cost) => ({ ...assistant(text, time), usage: {
    input: tokens - 100, output: 100, cacheRead: 0, cacheWrite: 0, totalTokens: tokens,
    cost: { input: cost, output: 0, cacheRead: 0, cacheWrite: 0, total: cost },
  } });
  append(user('Earlier request. '.repeat(120), 1)); append(paid('Earlier response. '.repeat(120), 2, 6000, .02));
  append(user('Recent request', 3)); append(paid('Recent response', 4, 10000, .04));
  const before = sessionUsage(session);
  summaryStream(session, 'Concise paid summary.', paid('', 0, 200, .005).usage);
  await session.compact();
  const first = sessionUsage(session);
  assert.ok(first.contextTokens < before.contextTokens); assert.equal(first.contextEstimated, true);
  assert.ok(first.cost > before.cost); assert.equal(first.cost, session.getSessionStats().cost);
  append(user('Next request. '.repeat(100), 5)); append(paid('Next response', 6, 20000, .025));
  const next = sessionUsage(session); await session.compact();
  const second = sessionUsage(session);
  assert.ok(second.contextTokens < next.contextTokens); assert.ok(second.cost > next.cost && second.cost > first.cost);
  const file = session.sessionFile; await runtime.switchSession(file);
  assert.deepEqual(sessionUsage(runtime.session), second);
}));

test('native SDK replies appear complete before a paused tool finishes, and remain after the final reply', async () => {
  let release, started;
  const waiting = new Promise(resolve => { release = resolve; }), began = new Promise(resolve => { started = resolve; });
  const tool = defineTool({ name: 'fixture_wait', label: 'Offline wait', description: 'Offline fixture only.', parameters: Type.Object({}), execute: async () => {
    started(); await waiting; return { content: [{ type: 'text', text: 'Fixture checked' }], details: {} };
  } });
  await fixture(async ({ session }) => {
    let turn = 0;
    session.agent.streamFunction = model => {
      const message = { ...assistant(++turn === 1 ? 'Let me check that file.' : 'Here is the complete result.', Date.now()), api: model.api, provider: model.provider, model: model.id };
      if (turn === 1) { message.stopReason = 'toolUse'; message.content.push({ type: 'toolCall', id: 'wait-call', name: 'fixture_wait', arguments: {} }); }
      return { async *[Symbol.asyncIterator]() { yield { type: 'done', reason: message.stopReason, message }; }, async result() { return message; } };
    };
    const run = session.prompt('Explain this file.');
    try {
      await began; assert.equal(session.isStreaming, true);
      assert.deepEqual(rows(session), [['user', 'Explain this file.'], ['assistant', 'Let me check that file.']]);
      assert.ok(transcriptMessages(session).every(message => message.id));
    } finally { release(); await run; }
    assert.deepEqual(rows(session).filter(([role]) => role !== 'tool'), [['user', 'Explain this file.'], ['assistant', 'Let me check that file.'], ['assistant', 'Here is the complete result.']]);
  }, [tool]);
});

test('native SDK abort saves the partial response and retains it across session reopen',()=>fixture(async({session})=>{
  let started;const began=new Promise(resolve=>{started=resolve;});
  session.agent.streamFunction=(model,_context,options)=>{
    const draft={...assistant('Partial answer before Stop',Date.now(),'pending'),api:model.api,provider:model.provider,model:model.id};
    const result=new Promise(resolve=>{const cancel=()=>resolve({...draft,stopReason:'aborted',errorMessage:'This operation was aborted'});options.signal.addEventListener('abort',cancel,{once:true});if(options.signal.aborted)cancel();});
    return {async *[Symbol.asyncIterator](){yield {type:'start',partial:draft};started();yield {type:'error',reason:'aborted',error:await result};},result:()=>result};
  };
  const running=session.prompt('Keep my stopped work');await began;await session.abort();await running;
  assert.deepEqual(rows(session),[['user','Keep my stopped work'],['assistant','Partial answer before Stop']]);
  assert.equal(session.messages.at(-1).stopReason,'aborted');
  assert.deepEqual(rows({sessionManager:SessionManager.open(session.sessionFile)}),rows(session));
}));

test('undo rejects every pre-compaction query, including retained context, while post-compaction undo preserves the summary', () => fixture(async ({ session, append }) => {
  append(user('Older request', 1)); append(assistant('Older response', 2));
  const kept = append(user('Retained request', 3)); append(assistant('Retained response', 4));
  session.sessionManager.appendCompaction('Keep this summary', kept, 800);session.refreshContext();
  const file=session.sessionFile,saved=readFileSync(file,'utf8'),leaf=session.sessionManager.getLeafId();
  assert.throws(()=>queryDraft(session,kept),/read-only/);assert.throws(()=>prepareQueryEdit(session,kept,'Changed'),/read-only/);await assert.rejects(undoQuery(session,kept),/read-only/);
  assert.equal(session.sessionManager.getLeafId(),leaf);assert.equal(readFileSync(file,'utf8'),saved);
  const target=append(user('Editable request',5));append(assistant('Remove this reply',6));append(user('Remove later query',7));append(assistant('Remove later reply',8));
  assert.deepEqual(await undoQuery(session,target),{text:'Editable request',attachment:null});assert.ok(session.messages.some(m=>m.role==='compactionSummary'));assert.ok(!JSON.stringify(session.messages).includes('Remove later'));
  assert.deepEqual(transcriptMessages({sessionManager:SessionManager.open(file)}),transcriptMessages(session));
  const replacement=append(user('Edited request',9));append(assistant('New answer',10));assert.equal(transcriptMessages(session).find(m=>m.id===replacement).readOnly,undefined);assert.equal(transcriptMessages(session).find(m=>m.id===kept).readOnly,true);
}));

test('undo of the first query persists an empty active branch without deleting saved chat files', () => fixture(async ({ session, append }) => {
  const first = append(user('Start over here', 1)); append(assistant('Old answer', 2));
  const file = session.sessionFile, saved = readFileSync(file, 'utf8');
  await undoQuery(session, first);
  assert.deepEqual(rows(session), []); assert.deepEqual(session.messages, []);
  assert.ok(readFileSync(file, 'utf8').startsWith(saved));
  assert.deepEqual(transcriptMessages({ sessionManager: SessionManager.open(file) }), []);
}));

test('undo also handles a user query at the leaf, which native navigation otherwise treats as a no-op', () => fixture(async ({ session, append }) => {
  append(user('Earlier', 1)); append(assistant('Earlier reply', 2));
  const leaf = append(user('Not answered yet', 3));
  assert.equal((await undoQuery(session, leaf)).text, 'Not answered yet');
  assert.deepEqual(rows(session), [['user', 'Earlier'], ['assistant', 'Earlier reply']]);
}));

test('undo does not rewind the currently selected model when the branch is reopened', () => fixture(async ({ session, append }) => {
  append(user('Earlier request', 1)); append(assistant('Earlier reply', 2));
  const target = append(user('Undo this request', 3)); append(assistant('Undo this reply', 4));
  const model = session.modelRuntime.getModel('openai', 'gpt-4o'); assert.ok(model);
  await session.setModel(model); await undoQuery(session, target);
  assert.equal(session.model.id, model.id);
  assert.equal(SessionManager.open(session.sessionFile).buildSessionContext().model.modelId, model.id);
  assert.deepEqual(rows(session), [['user', 'Earlier request'], ['assistant', 'Earlier reply']]);
}));

test('undo rejects assistant nodes, foreign IDs, abandoned queries, hidden failures and scheduled tasks', () => fixture(async ({ session, append }) => {
  const first = append(user('First', 1)), reply = append(assistant('Answer', 2));
  const hidden = append(user('Failed', 3)); append(assistant('Failure', 4, 'error'));
  const routine = append(user('[Scheduled routine: Morning check]\nPrivate routine task', 5)); append(assistant('Routine answer', 6));
  const count = session.sessionManager.getEntries().length;
  for (const id of [reply, 'another-bots-query', hidden, routine]) await assert.rejects(undoQuery(session, id), /active conversation/);
  assert.equal(session.sessionManager.getEntries().length, count);
  await undoQuery(session, first); await assert.rejects(undoQuery(session, first), /active conversation/);
}));

test('undo preserves text and image attachments separately from the editable query', () => fixture(async ({ session, append }) => {
  const snippet = '<user_attachment name="example.ts">\n' + 'private attached source\n'.repeat(1000) + '</user_attachment>';
  const image = { type: 'image', data: 'offline-image-fixture', mimeType: 'image/png' };
  const target = append(user([{ type: 'text', text: `Please review this.\n\n${snippet}` }, image], 1)); append(assistant('Old review', 2));
  const draft = await undoQuery(session, target);
  assert.equal(draft.text, 'Please review this.'); assert.ok(draft.text.length < 12000);
  assert.equal(draft.attachment.text, snippet); assert.deepEqual(draft.attachment.images, [image]);
  assert.deepEqual(draft.attachment.names, ['example.ts', 'Restored image 1.png']);
  assert.deepEqual(restoreQuery(user([image], 3)).attachment.images, [image]);
}));

test('opening an inline query draft is read-only and keeps its editable text separate from attachments', () => fixture(async ({ session, append }) => {
  const snippet='<user_attachment name="notes.txt">\nPrivate attachment body\n</user_attachment>';
  const target=append(user(`Edit this query.\n\n${snippet}`,1));append(assistant('Original response',2));
  const file=session.sessionFile,saved=readFileSync(file,'utf8'),leaf=session.sessionManager.getLeafId(),context=[...session.messages];
  const draft=queryDraft(session,target);
  assert.equal(draft.text,'Edit this query.');assert.deepEqual(draft.attachment.names,['notes.txt']);
  assert.equal(session.sessionManager.getLeafId(),leaf);assert.equal(readFileSync(file,'utf8'),saved);assert.deepEqual(session.messages,context);
}));

test('inline query validation rejects invalid edits before moving the active branch', () => fixture(async ({ session, append }) => {
  const target=append(user('Original query',1));const reply=append(assistant('Original response',2));
  const leaf=session.sessionManager.getLeafId(),saved=readFileSync(session.sessionFile,'utf8');
  for(const text of ['', '   ', 'x'.repeat(12001), null])assert.throws(()=>prepareQueryEdit(session,target,text),/query|Queries/);
  for(const id of [reply,'foreign-query'])assert.throws(()=>prepareQueryEdit(session,id,'Valid edit'),/active conversation/);
  assert.equal(session.sessionManager.getLeafId(),leaf);assert.equal(readFileSync(session.sessionFile,'utf8'),saved);
}));

test('edited queries retain original text/image attachments without exposing them in the editable text', () => fixture(async ({ session, append }) => {
  const snippet='<user_attachment name="source.ts">\nOriginal source\n</user_attachment>',image={type:'image',data:'original-image',mimeType:'image/png'};
  const target=append(user([{type:'text',text:`Original query.\n\n${snippet}`},image],1));append(assistant('Original response',2));
  const request=prepareQueryEdit(session,target,'Revised query.');
  assert.equal(request.text,`Revised query.\n\n${snippet}`);assert.deepEqual(request.images,[image]);
  assert.equal(prepareQueryEdit(session,target,'').text,snippet);
  assert.equal(queryDraft(session,target).text,'Original query.');
}));

test('saving an edited query regenerates with Pi without the abandoned messages returning', () => fixture(async ({ session, append }) => {
  append(user('Keep earlier query',1));append(assistant('Keep earlier response',2));
  const target=append(user('Replace this query',3));append(assistant('Remove old response',4));
  append(user('Remove later query',5));append(assistant('Remove later response',6));
  const request=prepareQueryEdit(session,target,'Edited query.\nKeep it specific.');
  await undoQuery(session,target);summaryStream(session,'Regenerated response.');
  await session.prompt(request.text);
  assert.deepEqual(rows(session),[['user','Keep earlier query'],['assistant','Keep earlier response'],['user','Edited query.\nKeep it specific.'],['assistant','Regenerated response.']]);
  assert.deepEqual(transcriptMessages({sessionManager:SessionManager.open(session.sessionFile)}),transcriptMessages(session));
  assert.ok(!session.messages.some(message=>typeof message.content==='string'&&message.content.includes('Remove later')));
}));

test('native peer requests use persistent specialist context without a fake user bubble or duplicate answer',()=>fixture(async({session,append})=>{
  append(user('Saved document excerpt: the rebate threshold is $40, page 8.',1));append(assistant('Document reviewed once.',2));
  let seen='';session.agent.streamFunction=(model,context)=>{seen=JSON.stringify(context.messages);const message={...assistant('The threshold is $40 (page 8).',Date.now()),api:model.api,provider:model.provider,model:model.id};return {async *[Symbol.asyncIterator](){yield {type:'done',reason:'stop',message};},async result(){return message;}};};
  await session.sendCustomMessage({customType:PEER_REQUEST,content:'Message from @writer:\nWhat is the rebate threshold?',display:false,details:{exchangeId:'peer-1'}},{triggerTurn:true});
  assert.match(seen,/Saved document excerpt/);assert.match(seen,/What is the rebate threshold/);
  assert.equal(session.messages.filter(item=>item.role==='user').length,1);
  assert.equal(session.messages.at(-1).content[0].text,'The threshold is $40 (page 8).');
  assert.deepEqual(rows(session),[['user','Saved document excerpt: the rebate threshold is $40, page 8.'],['assistant','Document reviewed once.'],['collaboration','']]);
  const before=transcriptMessages(session);assert.equal(before.at(-1).collaborationId,'peer-1');
  summaryStream(session);await session.compact();assert.deepEqual(transcriptMessages(session).slice(0,-1),before.map(message=>({...message,readOnly:true})));
  assert.deepEqual(transcriptMessages({sessionManager:SessionManager.open(session.sessionFile)}),transcriptMessages(session));
}));

test('outgoing collaboration anchors follow the caller branch through compaction and undo',()=>fixture(async({session,append})=>{
  const earlier='Keep this earlier request. '.repeat(120);append(user(earlier,1));append(assistant('Earlier answer. '.repeat(120),2));const query=append(user('Ask @pdf-bot for the threshold',3));
  session.sessionManager.appendCustomEntry(PEER_OUTGOING,{exchangeId:'outgoing-1'});append(assistant('@pdf-bot reports $40.',4));
  assert.equal(transcriptMessages(session).find(item=>item.role==='collaboration').collaborationId,'outgoing-1');
  summaryStream(session);await session.compact();assert.equal(transcriptMessages(session).filter(item=>item.role==='collaboration').length,1);
  await assert.rejects(undoQuery(session,query),/read-only/);
  const later=append(user('New unsealed request',5));session.sessionManager.appendCustomEntry(PEER_OUTGOING,{exchangeId:'outgoing-2'});append(assistant('Later answer',6));
  await undoQuery(session,later);assert.deepEqual(transcriptMessages(session).filter(item=>item.role==='collaboration').map(item=>item.collaborationId),['outgoing-1']);assert.ok(session.messages.some(message=>message.role==='compactionSummary'));
}));

test('native compaction failure leaves both transcript and context unchanged and adds no success divider', () => fixture(async ({ session, append }) => {
  append(user('Original request. '.repeat(120), 1)); append(assistant('Original answer. '.repeat(120), 2));
  append(user('Recent request', 3)); append(assistant('Recent answer', 4));
  const before = transcriptMessages(session), context = [...session.messages], leaf = session.sessionManager.getLeafId();
  session.agent.streamFunction = () => { throw new Error('Offline summary failure'); };
  await assert.rejects(session.compact(), /Offline summary failure/);
  assert.deepEqual(transcriptMessages(session), before); assert.deepEqual(session.messages, context);
  assert.equal(session.sessionManager.getLeafId(), leaf); assert.equal(session.isIdle, true);
}));

test('native compaction can be stopped without a divider, lost chat, or a stranded busy session', () => fixture(async ({ session, append }) => {
  append(user('Long request. '.repeat(120), 1)); append(assistant('Long answer. '.repeat(120), 2));
  append(user('Recent request', 3)); append(assistant('Recent answer', 4));
  const before = transcriptMessages(session); let started;
  const began = new Promise(resolve => { started = resolve; });
  session.agent.streamFunction = (model, _context, options) => {
    const result = new Promise(resolve => {
      const cancel = () => resolve({ ...assistant('', Date.now(), 'aborted'), api: model.api, provider: model.provider, model: model.id, errorMessage: 'Compaction cancelled' });
      options.signal.addEventListener('abort', cancel, { once: true }); started();
    });
    return { async *[Symbol.asyncIterator]() { yield { type: 'error', reason: 'aborted', error: await result }; }, result: () => result };
  };
  const compacting = session.compact(); await began;
  assert.equal(session.isCompacting, true); session.abortCompaction();
  await assert.rejects(compacting, /cancelled|aborted/i);
  assert.deepEqual(transcriptMessages(session), before); assert.equal(session.isIdle, true);
}));

test('Pi newSession clears only this conversation and preserves bot configuration, routines, workspace and archives', () => fixture(async ({ root, store, bot, runtime, session, append }) => {
  bot.instructions = 'A careful developer'; bot.memory = ['Prefer small changes'];
  bot.workspace = path.join(root, 'project'); mkdirSync(bot.workspace); writeFileSync(path.join(bot.workspace, 'keep.txt'), 'Created during the old chat');
  store.data.routines.push({ id: 'keep-routine', botId: bot.id, name: 'Keep this routine', prompt: 'Keep running', enabled: true }); await store.save();
  append(user('Old conversation', 1)); append(assistant('Old reply', 2));
  const file = session.sessionFile, saved = readFileSync(file, 'utf8'), profile = structuredClone(bot), routines = structuredClone(store.data.routines), model = session.model;
  let rebound = 0; runtime.setRebindSession(async () => { rebound++; });
  assert.equal((await runtime.newSession()).cancelled, false);
  assert.equal(rebound, 1); assert.notEqual(runtime.session, session); assert.notEqual(runtime.session.sessionFile, file);
  assert.deepEqual(runtime.session.messages, []); assert.deepEqual(transcriptMessages(runtime.session), []);
  assert.deepEqual(bot, profile); assert.deepEqual(store.data.routines, routines);
  assert.equal(readFileSync(path.join(bot.workspace, 'keep.txt'), 'utf8'), 'Created during the old chat');
  assert.equal(readFileSync(file, 'utf8'), saved); assert.equal(runtime.session.model.id, model.id);
  assert.ok(runtime.session.systemPrompt.includes('A careful developer')); assert.ok(runtime.session.systemPrompt.includes('Prefer small changes'));
}));
