import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, existsSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const electron = new URL('./fixtures/electron-stub.mjs', import.meta.url).href;
registerHooks({ resolve(specifier, context, next) { return specifier === 'electron' ? { url: electron, shortCircuit: true } : next(specifier, context); } });
const { Engine } = await import('../dist/main/agents/engine.js');
const { Store, createBot, closeStores, profileText, writeProfile, settleProfiles, blockWrites, unblockWrites } = await import('./profile-fixture.mjs');
const { SessionManager, createAgentSession, ModelRuntime } = await import('@earendil-works/pi-coding-agent');
const { InMemoryCredentialStore } = await import('@earendil-works/pi-ai');
const { deleteBot } = await import('../dist/main/agents/bot-deletion.js');
const { Scheduler } = await import('../dist/main/agents/scheduler.js');
const { workspaceTools } = await import('../dist/main/workspace/workspace.js');
const { subagentTool } = await import('../dist/main/agents/subagents.js');
const { engineGateway } = await import('../dist/main/integrations/telegram/engine-gateway.js');
const { qnaTool } = await import('../dist/main/agents/qna.js');
const { toMessages } = await import('../dist/main/chat/messages.js');
const settle = settleProfiles;
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const model = { provider: 'fixture', id: 'selected', name: 'Selected', reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 10000, maxTokens: 1000 };

async function fixture(work) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'pikins-engine-recovery-')), store = new Store(root);
  const engine = new Engine(store, {}, root, path.join(root, 'docfoo-home')), bot = store.data.bots[0], manager = SessionManager.create(root, path.join(root, 'sessions'));
  bot.modelKey = bot.defaultModelKey = 'fixture/selected'; bot.thinking = bot.defaultThinking = 'off';
  const reports = []; engine.onAlert = (_title, message) => reports.push(message); engine.available = [model];
  let prompts = 0, aborts = 0;
  const session = {
    model, thinkingLevel: 'off', isIdle: true, messages: [], sessionManager: manager, sessionId: manager.getSessionId(), agent: { finishTurn: undefined },
    getSessionStats() { return { cost: 0, tokens: { input: 0, output: 0 }, contextUsage: { tokens: 1, percent: 0 } }; },
    getAvailableThinkingLevels: () => ['off', 'low'], setThinkingLevel(value) { this.thinkingLevel = value; }, async setModel(value) { this.model = value; },
    getActiveToolNames: () => [], setActiveToolsByName() {}, abortCompaction() {}, async abort() { aborts++; },
    async sendCustomMessage(message) { manager.appendCustomMessageEntry(message.customType,message.content,message.display,message.details);this.messages=manager.buildSessionContext().messages; },
    async prompt(text) { prompts++; const user = { role: 'user', content: text, timestamp: Date.now() }; const assistant = { role: 'assistant', content: [{ type: 'text', text: 'Done' }], timestamp: Date.now(), stopReason: 'stop' }; this.messages.push(user, assistant); manager.appendMessage(user); manager.appendMessage(assistant); },
  };
  const host = { botId: bot.id, session, runtime: { async dispose() {} }, stop() {}, usedAt: Date.now(), skillsRevision: engine.skills.revision };
  engine.hosts.set(bot.id, host);
  const save = store.writer.commit;
  try { await work({ root, store, engine, bot, session, host, reports, prompts: () => prompts, aborts: () => aborts }); }
  finally { store.writer.commit = save; await engine.shutdownForUpdate(); await settle(); await closeStores(root);rmSync(root, { recursive: true, force: true }); }
}

test('each bot model request receives a fresh UTC/device-timezone section without mutating persisted context',()=>fixture(async({engine,bot,session})=>{
  const contexts=[],source={messages:[]},prompt=session.prompt;
  session.agent.streamFunction=(_model,context)=>{contexts.push(context);return {};};
  session.prompt=async function(...args){await this.agent.streamFunction(model,source);return prompt.apply(this,args);};
  await engine.run(bot.id,'First time check');await new Promise(resolve=>setTimeout(resolve,20));await engine.run(bot.id,'Second time check');
  const clock=context=>context.messages.at(-1).sections['pikins.current_time'];assert.match(clock(contexts[0]),/Current time: .*UTC.*Device timezone:/);assert.notEqual(clock(contexts[0]),clock(contexts[1]));assert.deepEqual(source.messages,[]);
}));

for (const failure of ['save', 'initial statistics', 'final statistics', 'missing bot']) test(`Engine cleans up all runtime state after ${failure} failure and accepts later work`, () => fixture(async ({ store, engine, bot, session, prompts }) => {
  const prompt = session.prompt, stats = session.getSessionStats, save = store.writer.commit; let reads = 0;
  if (failure.includes('statistics')) session.getSessionStats = function () { if (++reads === (failure === 'initial statistics' ? 1 : 2)) throw new Error('statistics failed'); return stats.call(this); };
  else session.prompt = async function (...args) { await prompt.apply(this, args); if (failure === 'save') store.writer.commit = () => { throw new Error('disk full'); }; else store.data.bots = store.data.bots.filter(item => item.id !== bot.id); };
  await assert.rejects(engine.run(bot.id, 'First request'), /disk full|statistics failed|Unknown bot/); await settle();
  assert.equal(session.agent.finishTurn, undefined);
  assert.equal(engine.activeRuns.size, 0); assert.equal(engine.queues.size, 0); assert.equal(engine.activity.size, 0); assert.equal(engine.activitySince.size, 0); assert.equal(engine.activeToolStatuses.size, 0); assert.equal(engine.collaboration.current(bot.id), undefined);
  if (!store.data.bots.includes(bot)) store.data.bots.push(bot);
  store.writer.commit = save; session.prompt = prompt; session.getSessionStats = stats;
  assert.equal(engine.isBusy(bot.id), false); const before = prompts(); assert.equal(await engine.run(bot.id, 'Explicit new request'), 'Done'); assert.equal(prompts(), before + 1);
}));

test('completed Engine answers and synchronous teammate tool results retain their full tail',()=>fixture(async({engine,store,bot,session})=>{
  const text='x'.repeat(50001)+'🙂\n```ts\nconst complete = true;\n```\nEND_SENTINEL';
  session.prompt=async function(query){const user={role:'user',content:query,timestamp:1},answer={role:'assistant',content:[{type:'text',text}],timestamp:2,stopReason:'stop'};this.messages.push(user,answer);this.sessionManager.appendMessage(user);this.sessionManager.appendMessage(answer);};
  assert.equal(await engine.run(bot.id,'Long answer'),text);
  const caller=createBot('Caller');await store.transaction(()=>store.data.bots.push(caller));
  engine.collaboration.request=async()=>({answer:text,exchange:{id:'exchange',fromId:caller.id,toId:bot.id}});
  const tool=engine.coordinationTools(caller).find(tool=>tool.name==='ask_bot'),result=await tool.execute('request',{recipient:bot.id,question:'Complete result'});
  assert.equal(result.content[0].text,text);
}));

test('fixture teardown drains metadata before removing the bot and emits no Unknown bot alert',()=>fixture(async({root,store,engine,host,reports})=>{
  const worker=createBot('Teardown fixture');store.data.bots.push(worker);await store.save();
  const manager=SessionManager.create(root,path.join(root,'sessions',worker.id));let disposed=false;
  const fixtureHost={...host,botId:worker.id,session:{...host.session,sessionManager:manager,sessionId:manager.getSessionId()},runtime:{async dispose(){disposed=true;}}};
  engine.hosts.set(worker.id,fixtureHost);
  await engine.prepareBotDeletion(worker.id);engine.forgetBot(worker.id);
  await store.transaction(()=>{store.data.bots=store.data.bots.filter(bot=>bot.id!==worker.id);});await store.flush();await settle();
  assert.equal(disposed,true);assert.equal(engine.retiring.size,0);assert.equal(engine.hosts.has(worker.id),false);assert.equal(reports.some(message=>message.includes('Unknown bot')),false);
}));

test('optional capability availability during SDK creation gives every waiter a fresh host',()=>fixture(async({engine,bot,host})=>{
  engine.hosts.delete(bot.id);const gate=deferred();let creations=0,retired=0;
  engine.createHost=async id=>{creations++;if(creations===1)await gate.promise;const result={...host,botId:id};engine.hosts.set(id,result);return result;};
  engine.retireHost=async id=>{retired++;engine.hosts.delete(id);};
  const first=engine.getHost(bot.id),second=engine.getHost(bot.id);engine.marimo.onAvailabilityChanged();gate.resolve();
  const [one,two]=await Promise.all([first,second]);assert.equal(one,two);assert.equal(creations,2);assert.equal(retired,1);assert.equal(engine.loading.size,0);assert.equal(engine.stale.has(bot.id),false);
}));

test('pre-prompt statistics failure does not hide or alter a previously successful conversation',()=>fixture(async({engine,bot,session})=>{
  session.sessionManager.appendMessage({role:'user',content:'Previous successful request',timestamp:1});
  session.getSessionStats=()=>{throw new Error('statistics failed');};
  await assert.rejects(engine.run(bot.id,'Not submitted'),/statistics failed/);
  assert.equal(bot.hiddenTurnTimes?.length??0,0);assert.equal(session.sessionManager.getBranch().filter(entry=>entry.type==='message').length,1);assert.equal(engine.activeRuns.size,0);
}));

test('DocFoo preference/path changes roll back without invalidating runtime state, and failed collections leave no empty folder',()=>fixture(async({root,store,engine})=>{
  const docfoo=engine.docfoo,library=path.join(root,'library'),other=path.join(root,'other-library');
  mkdirSync(path.join(library,'resources'),{recursive:true});mkdirSync(path.join(other,'resources'),{recursive:true});
  store.data.docfoo.library=library;store.data.docfoo.executable='fixture.exe';store.data.docfoo.install={status:'installed',phase:'ready',message:'Fixture',version:'0.1.4'};store.data.docfoo.scope='current';await store.save();
  docfoo.graphs=['current','other'];docfoo.models={current:['fixture']};docfoo.ready=true;
  docfoo.environment.connections.options=()=>[{key:'fixture/selected',name:'Selected',vision:true,levels:['off']}];
  const before=JSON.stringify(store.data),graphs=docfoo.graphs,models=docfoo.models,revision=store.revision;
  blockWrites(store.file);
  for(const change of [async ()=>await docfoo.setScanParallel(true),async ()=>await docfoo.chooseModels('fixture/selected','fixture/selected'),async ()=>await docfoo.selectGraph('other'),async ()=>await docfoo.configure('library',other),async ()=>await docfoo.createCollection('Failed collection')]){
    await assert.rejects(change);assert.equal(JSON.stringify(store.data),before);assert.equal(store.revision,revision);assert.equal(docfoo.graphs,graphs);assert.equal(docfoo.models,models);assert.equal(docfoo.ready,true);
  }
  assert.deepEqual(readdirSync(path.join(library,'resources')),[]);unblockWrites(store.file);
}));

test('warm sessions cannot prompt a different model from an available explicit selection', () => fixture(async ({ engine, bot, session, prompts }) => {
  bot.modelKey='fixture/selected';session.model={...model,id:'unintended'};
  await assert.rejects(engine.run(bot.id,'Do not send'),/does not match/);assert.equal(prompts(),0);session.model=model;
}));

test('unavailable explicit/default models cannot wake a cold session or prompt a warm one', () => fixture(async ({ store, engine, bot, prompts }) => {
  let creations = 0; engine.createHost = async () => { creations++; throw new Error('Unexpected SDK creation'); };
  for (const key of ['modelKey', 'defaultModelKey']) {
    bot.modelKey = null; bot.defaultModelKey = null; bot[key] = 'other/missing';
    await assert.rejects(engine.run(bot.id, 'Do not reroute'), /Selected model.*unavailable/);
    assert.equal(prompts(), 0);
    const host = engine.hosts.get(bot.id); engine.hosts.delete(bot.id);
    await assert.rejects(engine.getHost(bot.id), /Selected model.*unavailable/); assert.equal(creations, 0); engine.hosts.set(bot.id, host);
  }
  bot.modelKey = null; bot.defaultModelKey = null; await store.save();
}));

test('a missing model can be explicitly replaced without waking or falling back; failed replacement rolls back', () => fixture(async ({ root, store, engine, bot }) => {
  const host = engine.hosts.get(bot.id); engine.hosts.delete(bot.id); bot.modelKey = 'missing/model'; await store.save();
  const before = profileText(store.file), revision = store.revision; blockWrites(store.file);
  await assert.rejects(engine.setModel(bot.id, 'fixture/selected')); assert.equal(bot.modelKey, 'missing/model'); assert.equal(profileText(store.file), before); assert.equal(store.revision, revision);
  unblockWrites(store.file); await engine.setModel(bot.id, 'fixture/selected'); assert.equal(bot.modelKey, 'fixture/selected'); assert.equal(engine.hosts.size, 0); engine.hosts.set(bot.id, host);
}));

test('failed live model/thinking changes restore both the profile and actual session selections', () => fixture(async ({ store, engine, bot, session }) => {
  const other = { ...model, id: 'other' }; engine.available.push(other); bot.modelKey = 'fixture/selected'; await store.save();
  const before = JSON.stringify(store.data), revision = store.revision; blockWrites(store.file);
  await assert.rejects(engine.setModel(bot.id, 'fixture/other')); assert.equal(session.model, model); assert.equal(bot.modelKey, 'fixture/selected'); assert.equal(JSON.stringify(store.data), before); assert.equal(store.revision, revision); assert.equal(engine.operations.size, 0);
  await assert.rejects(engine.setThinking(bot.id, 'low')); assert.equal(session.thinkingLevel, 'off'); assert.equal(JSON.stringify(store.data), before); assert.equal(engine.operations.size, 0);
  unblockWrites(store.file);
}));

test('deletion excludes chat, host/model/browser work, approvals, delegation, routines and duplicate deletion across the await', () => fixture(async ({ store, engine, bot }) => {
  const worker = createBot('Worker'); store.data.bots.push(worker); await store.save();
  const storage = deferred(), entered = deferred(); let forgotten = 0;
  const scheduler = new Scheduler(store, async () => { throw new Error('Deleted routine ran'); }, () => {});
  const routine = await scheduler.add({ botId: worker.id, name: 'Routine', prompt: 'Task', schedule: { kind: 'interval', minutes: 2 } });
  const pending = deleteBot(store, worker.id, { busy: id => engine.isBusy(id), prepare: async () => {}, clearStorage: async () => { entered.resolve(); await storage.promise; }, forget: () => { forgotten++; } });
  await entered.promise; assert.equal(store.isDeleting(worker.id), true); assert.equal(store.bot(worker.id), worker);
  assert.throws(() => engine.run(worker.id, 'Race'), /being deleted/); await assert.rejects(engine.getHost(worker.id), /being deleted/);
  await assert.rejects(engine.setModel(worker.id, 'fixture/selected'), /being deleted/); await assert.rejects(engine.setThinking(worker.id, 'off'), /being deleted/);
  assert.throws(() => engine.browser(worker.id), /being deleted/); await assert.rejects(async () => await engine.activate(worker.id), /being deleted/);
  await assert.rejects(engine.approvals.request(worker.id, 'write_file', 'Race'), /being deleted/); assert.throws(() => engine.collaboration.task(worker.id), /being deleted/);
  await assert.rejects(async () => await scheduler.add({ botId: worker.id, name: 'Race', prompt: 'Task', schedule: { kind: 'interval', minutes: 1 } }), /being deleted/);
  await scheduler.tick(routine.nextRunAt); assert.equal(routine.running, false);
  const parent = engine.collaboration.task(bot.id); engine.collaboration.begin(parent);
  await assert.rejects(engine.collaboration.dispatch(bot.id, worker.id, 'Race'), /being deleted/); engine.collaboration.finish(parent);
  await assert.rejects(deleteBot(store, worker.id, { busy: () => false }), /being deleted/);
  await assert.rejects(deleteBot(store, 'builtin-docfoo', { busy: () => false }), /locked/);
  storage.resolve(); await pending; assert.equal(forgotten, 1); assert.equal(store.isDeleting(worker.id), false); assert.equal(store.data.bots.includes(worker), false); assert.equal(store.data.routines.includes(routine), false);
}));

test('storage/profile deletion failures release exclusion and preserve the same bot, grants, routines and selection', () => fixture(async ({ store, engine }) => {
  const worker = createBot('Worker'); store.data.bots.push(worker); store.data.activeBotId = worker.id;
  store.data.composio.grants.push({ id: 'grant', botId: worker.id, toolkit: 'fixture', accountId: 'account', accountLabel: 'Fixture', tools: [], sessionId: null, updatedAt: 0 }); await store.save();
  const before = JSON.stringify(store.data), disk = profileText(store.file), revision = store.revision; let forgotten = 0;
  const services = { busy: () => false, prepare: async () => {}, clearStorage: async () => { throw new Error('Storage failed'); }, forget: () => { forgotten++; } };
  await assert.rejects(deleteBot(store, worker.id, services), /Storage failed/); assert.equal(store.availableBot(worker.id), worker); assert.equal(JSON.stringify(store.data), before);
  blockWrites(store.file); services.clearStorage = async () => {};
  await assert.rejects(deleteBot(store, worker.id, services)); assert.equal(store.availableBot(worker.id), worker); assert.equal(JSON.stringify(store.data), before); assert.equal(profileText(store.file), disk); assert.equal(store.revision, revision); assert.equal(forgotten, 0);
  unblockWrites(store.file); await deleteBot(store, worker.id, services); assert.equal(forgotten, 1);
}));

test('desktop/shared Deny is terminal before tools resume, cancels parallel approvals and preserves unrelated queued work', () => fixture(async ({ store, engine, bot, session, aborts }) => {
  const requested = deferred(); let subsequentCalls = 0, task;
  const read = engine.guardTool(bot.id, { name: 'read_file', execute: async () => { subsequentCalls++; return { content: [], details: {} }; } });
  session.prompt = async text => {
    if (text === 'Explicit independent request') return;
    task = engine.collaboration.current(bot.id);
    const time=Date.now();session.sessionManager.appendMessage({role:'user',content:text,timestamp:time});
    engine.responses.set(bot.id,{id:'partial',text:'Work explained before denial',time:time+1,state:'streaming'});
    const one = engine.approvals.request(bot.id, 'write_file', 'One', task.controller.signal), two = engine.approvals.request(bot.id, 'write_file', 'Two', task.controller.signal);
    await store.flush();requested.resolve(store.data.approvals.at(-2));
    assert.equal(await one, false); assert.equal(await two, false);
    await assert.rejects(read.execute('next', {}, new AbortController().signal));
    assert.equal(await engine.approvals.request(bot.id, 'write_file', 'Retry', task.controller.signal), false);
    await assert.rejects(engine.collaboration.dispatch(bot.id, '@docfoo', 'Reroute'), /stopped/);
  };
  const first = engine.run(bot.id, 'Rejected objective'), rejection = assert.rejects(first, /stopped/), approval = await requested.promise;
  const next = engine.collaboration.task(bot.id), later = engine.run(bot.id, 'Explicit independent request', undefined, next);
  assert.equal(await engine.approvals.respond(approval.id, 'deny'), true); assert.equal(task.controller.signal.aborted, true); assert.equal(next.controller.signal.aborted, false);
  await rejection;
  assert.ok(session.sessionManager.getBranch().some(entry=>entry.type==='custom'&&entry.customType==='pikins.partial-response'&&entry.data?.state==='stopped'));
  assert.equal(bot.hiddenTurnTimes?.length??0,0);
  await later; await settle(); assert.equal(subsequentCalls, 0); assert.ok(aborts() > 0); assert.equal(engine.isBusy(bot.id), false);
}));

test('Telegram Deny uses the same owning-task policy; stale approval IDs cannot stop a newer task', () => fixture(async ({ store, engine, bot }) => {
  const task = engine.collaboration.task(bot.id); engine.collaboration.begin(task);
  const waiting = engine.approvals.request(bot.id, 'marimo_execute', 'Notebook execution', task.controller.signal, 'book', 'epoch'); await store.flush();const item = store.data.approvals.at(-1);
  const gateway = engineGateway(engine, store); assert.equal(await gateway.approve(task.root.id, item.id, false), true); assert.equal(task.controller.signal.aborted, true); assert.equal(await waiting, false); engine.collaboration.finish(task);
  const newer = engine.collaboration.task(bot.id); engine.collaboration.begin(newer);
  assert.equal(await gateway.approve(task.root.id, item.id, false), false); assert.equal(newer.controller.signal.aborted, false); engine.collaboration.finish(newer);
}));

test('expiry/internal cancellation does not become human Deny, while denial still stops work if its audit save fails', () => fixture(async ({ store, engine, bot }) => {
  for (const source of ['expired', 'internal', 'audit failure']) {
    const task = engine.collaboration.task(bot.id); engine.collaboration.begin(task);
    const waiting = engine.approvals.request(bot.id, 'write_file', source, task.controller.signal);await store.flush();const item = store.data.approvals.at(-1), save = store.writer.commit;
    if (source === 'expired') { item.expiresAt = 0; await engine.approvals.respond(item.id, false, 'expired', 'internal'); }
    else if (source === 'internal') engine.approvals.cancelBot(bot.id);
    else { store.writer.commit = () => { throw new Error('audit disk failed'); }; await assert.rejects(async () => await engine.approvals.respond(item.id, 'deny'), /audit disk failed/); store.writer.commit = save; }
    assert.equal(await waiting, false); assert.equal(task.controller.signal.aborted, source === 'audit failure'); engine.collaboration.finish(task);
  }
}));

test('cold workspace bot sessions expose shared coding tools and subagent, not unrestricted Pi built-ins', () => fixture(async ({ root, store, engine, bot }) => {
  const runtime = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: path.join(root, 'pi', 'models.json') });
  await runtime.setRuntimeApiKey('openai', 'offline-tools'); const selected = runtime.getModel('openai', 'gpt-4o-mini');
  engine.modelRuntime = runtime; engine.available = [selected]; bot.modelKey = 'openai/gpt-4o-mini'; bot.workspace = root; await store.save(); engine.hosts.delete(bot.id);
  const host = await engine.getHost(bot.id), names = host.session.getActiveToolNames();
  for (const name of ['read_file', 'list_files', 'search_files', 'write_file', 'edit_file', 'run_shell', 'subagent']) assert.ok(names.includes(name), name);
  for (const name of ['bash', 'edit', 'write']) assert.equal(names.includes(name), false, name);
  assert.match(host.session.systemPrompt, /external read\/list\/write/);
  const { startSubagent, finishSubagent, describeSubagentAction, SUBAGENT_PROGRESS } = await import('../dist/shared/agents/subagent-progress.js');
  const emit = Reflect.get(host.session, '_emit').bind(host.session), id = 'progress-fixture';
  const user = { role: 'user', content: 'Inspect the workspace', timestamp: Date.now() };
  host.session.sessionManager.appendMessage(user);
  host.session.sessionManager.appendMessage({ role: 'assistant', content: [{ type: 'toolCall', id, name: 'subagent', arguments: { agent: 'explore', task: 'Inspect' } }], timestamp: Date.now(), api: selected.api, provider: selected.provider, model: selected.id, stopReason: 'toolUse', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
  emit({ type: 'tool_execution_start', toolCallId: id, toolName: 'subagent', args: { agent: 'explore', task: 'Inspect' } });
  assert.deepEqual(engine.snapshot().views.find(view => view.bot.id === bot.id).subagents, [], 'No working child animation while setup may still be pending');
  const progress = startSubagent(id, 'explore', 'Inspect');
  progress.actions.push({ id: 'read', ...describeSubagentAction('read_file', { path: 'source.txt' }), state: 'running', startedAt: Date.now() });
  emit({ type: 'tool_execution_update', toolCallId: id, toolName: 'subagent', args: {}, partialResult: { details: { subagentProgress: progress } } });
  assert.equal(engine.snapshot().views.find(view => view.bot.id === bot.id).subagents[0].actions[0].detail, 'source.txt');
  emit({ type: 'tool_execution_end', toolCallId: id, toolName: 'subagent', result: { details: { subagentProgress: finishSubagent(progress, 'completed') } }, isError: false });
  await engine.ensureHistory(bot.id);
  const view = engine.snapshot().views.find(view => view.bot.id === bot.id);
  assert.equal(view.messages.find(message => message.role === 'subagent').subagent.state, 'completed'); assert.deepEqual(view.subagents, []);
  assert.ok(host.session.sessionManager.getBranch().some(entry => entry.type === 'custom' && entry.customType === SUBAGENT_PROGRESS));
  assert.equal(JSON.stringify(host.session.sessionManager.buildSessionContext()).includes('source.txt'), false);
  const firstCardId = view.messages.find(message => message.role === 'subagent').subagent.id;
  emit({ type: 'tool_execution_start', toolCallId: id, toolName: 'subagent', args: { agent: 'explore', task: 'Inspect again' } });
  emit({ type: 'tool_execution_update', toolCallId: id, toolName: 'subagent', args: {}, partialResult: { details: { subagentProgress: startSubagent(id, 'explore', 'Inspect again') } } });
  emit({ type: 'tool_execution_end', toolCallId: id, toolName: 'subagent', result: { details: { subagentProgress: finishSubagent(startSubagent(id, 'explore', 'Inspect again'), 'completed') } }, isError: false });
  await engine.ensureHistory(bot.id);
  const cards = engine.snapshot().views.find(view => view.bot.id === bot.id).messages.filter(message => message.role === 'subagent');
  assert.equal(cards.length, 2); assert.equal(cards[0].subagent.id, firstCardId); assert.notEqual(cards[0].subagent.id, cards[1].subagent.id);
  for (const state of ['failed', 'stopped']) {
    const key = 'terminal-' + state;
    emit({ type: 'tool_execution_start', toolCallId: key, toolName: 'subagent', args: { agent: 'work', task: state } });
    emit({ type: 'tool_execution_end', toolCallId: key, toolName: 'subagent', result: { details: { subagentProgress: finishSubagent(startSubagent(key, 'work', state), state, 'Task ' + state) } }, isError: false });
    await engine.ensureHistory(bot.id);
    assert.equal(engine.snapshot().views.find(view => view.bot.id === bot.id).messages.find(message => message.subagent?.task === state).subagent.state, state);
  }
}));

test('Deny inside a fresh child cancels the parent task without another child or parent model call', () => fixture(async ({ root, store, engine, bot, host, session: fake }) => {
  const runtime = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: path.join(root, 'pi', 'models.json') });
  await runtime.setRuntimeApiKey('openai', 'offline-child-denial'); const selected = runtime.getModel('openai', 'gpt-4o-mini');
  bot.modelKey = 'openai/gpt-4o-mini'; bot.workspace = root; bot.subagentSettings = { explore: { modelKey: 'openai/gpt-4o-mini', thinking: 'off' }, work: { modelKey: 'openai/gpt-4o-mini', thinking: 'off' } }; engine.available = [selected]; await store.save();
  let parentCalls = 0, childCalls = 0;
  const response = (model, content) => ({ role: 'assistant', timestamp: Date.now(), api: model.api, provider: model.provider, model: model.id, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: 'toolUse', content });
  const stream = message => ({ async *[Symbol.asyncIterator]() { yield { type: 'done', reason: message.stopReason, message }; }, async result() { return message; } });
  const childTool = subagentTool(bot, { approvals: engine.approvals, connection: () => host.session, tasks: engine.projectTasks, agentDir: path.join(root, 'pi'), guard: tool => engine.guardTool(bot.id, tool), createSession: async options => {
    const result = await createAgentSession(options);
    result.session.agent.streamFunction = async model => { childCalls++; return stream(response(model, [{ type: 'toolCall', id: 'child-write', name: 'write_file', arguments: { path: 'denied-child.txt', content: 'no' } }])); };
    return result;
  } });
  const { session } = await createAgentSession({ cwd: root, agentDir: path.join(root, 'pi'), modelRuntime: runtime, model: selected, sessionManager: fake.sessionManager, resourceLoader: engine.loader(bot), customTools: [engine.guardTool(bot.id, childTool)], tools: ['subagent'] });
  host.session = session; host.runtime = { dispose: async () => session.dispose() };
  session.agent.streamFunction = async model => { parentCalls++; return stream(response(model, [{ type: 'toolCall', id: 'delegate', name: 'subagent', arguments: { agent: 'work', task: 'Write the requested file' } }])); };
  const running = engine.run(bot.id, 'Delegate a change'), rejected = assert.rejects(running, /stopped|aborted/i);
  let approval;
  for (let i = 0; i < 100 && !approval; i++) { approval = store.data.approvals.find(item => item.status === 'pending'); if (!approval) await settle(); }
  assert.ok(approval); assert.equal(approval.botId, bot.id); assert.ok(approval.taskId); assert.match(approval.description, /work subagent/);
  await engine.approvals.respond(approval.id, 'deny'); await rejected;
  assert.equal(parentCalls, 1); assert.equal(childCalls, 1); assert.equal(existsSync(path.join(root, 'denied-child.txt')), false); assert.equal(engine.isBusy(bot.id), false);
}));

test('the real offline SDK loop makes no further model or tool calls after Deny, then accepts a fresh request', () => fixture(async ({ root, store, engine, bot, host, session: fake }) => {
  const runtime=await ModelRuntime.create({credentials:new InMemoryCredentialStore(),modelsPath:path.join(root,'pi','models.json')});
  await runtime.setRuntimeApiKey('openai','offline-denial-fixture');const actualModel=runtime.getModel('openai','gpt-4o-mini');
  bot.modelKey='openai/gpt-4o-mini';engine.available=[actualModel];await store.save();
  bot.workspace=root;const tools=workspaceTools(bot,engine.approvals,undefined,engine.projectTasks);
  let reads=0,calls=0,mode='rejected';const read=tools.find(tool=>tool.name==='read_file'),originalRead=read.execute;
  read.execute=async(...args)=>{reads++;return originalRead(...args);};
  const {session}=await createAgentSession({cwd:root,agentDir:path.join(root,'pi'),modelRuntime:runtime,model:actualModel,sessionManager:fake.sessionManager,resourceLoader:engine.loader(bot),customTools:tools.map(tool=>engine.guardTool(bot.id,tool)),tools:tools.map(tool=>tool.name)});
  host.session=session;host.runtime={dispose:async()=>session.dispose()};
  session.agent.streamFunction=async model=>{
    calls++;if(mode==='rejected'&&calls>2)throw new Error('Unexpected further model call after Deny.');
    const message={role:'assistant',timestamp:Date.now(),api:model.api,provider:model.provider,model:model.id,usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}},stopReason:mode==='fresh'?'stop':'toolUse',content:mode==='fresh'?[{type:'text',text:'Fresh request works'}]:[{type:'toolCall',id:'denial-tool-'+calls,name:calls===1?'write_file':'read_file',arguments:calls===1?{path:'should-not-exist.txt',content:'Denied'}:{path:'pikins.json'}}]};
    return {async *[Symbol.asyncIterator](){yield {type:'done',reason:message.stopReason,message};},async result(){return message;}};
  };
  const pending=engine.run(bot.id,'Reject this objective'),rejection=assert.rejects(pending,/stopped|aborted/i);
  let item;for(let i=0;i<100&&!item;i++){item=store.data.approvals.find(item=>item.status==='pending');if(!item)await settle();}
  assert.ok(item,'SDK did not request its approval');await engine.approvals.respond(item.id,'deny');await rejection;await settle();
  assert.equal(calls,1);assert.equal(reads,0);assert.equal(existsSync(path.join(root,'should-not-exist.txt')),false);assert.equal(engine.isBusy(bot.id),false);
  mode='fresh';assert.equal(await engine.run(bot.id,'Explicit fresh objective'),'Fresh request works');assert.equal(calls,2);
  const preparing=deferred(),release=deferred(),prompt=session.prompt;
  session.prompt=async function(...args){preparing.resolve();await release.promise;return prompt.apply(this,args);};
  const early=engine.run(bot.id,'Stop while the SDK prepares'),earlyRejection=assert.rejects(early,/stopped|aborted/i);
  await preparing.promise;engine.stop(bot.id);release.resolve();await earlyRejection;assert.equal(calls,2);
  session.prompt=prompt;assert.equal(await engine.run(bot.id,'Explicit request after early Stop'),'Fresh request works');assert.equal(calls,3);
}));

test('denying nested detached work stops its waiting coordinator and descendants, not siblings; reports cannot reroute it', () => fixture(async ({ store,engine,bot }) => {
  const team=engine.collaboration,writer=createBot('Writer'),researcher=createBot('Researcher'),other=createBot('Other');store.data.bots.push(writer,researcher,other);await store.save();
  const requested=deferred(),sibling=deferred();let writerTask,researchTask,siblingTask;
  team.anchor=(_task,exchange)=>{exchange.fromEntryId='test-anchor-'+exchange.id;};
  team.onComplete=()=>{};
  engine.run=async(id,_text,_images,task)=>{
    try{
      team.begin(task);
      if(id===writer.id){writerTask=task;return(await team.request(writer.id,researcher.id,'Verify')).answer;}
      if(id===other.id){siblingTask=task;await sibling.promise;return'Independent result';}
      researchTask=task;const pending=engine.approvals.request(id,'write_file','Denied nested work',task.controller.signal);await store.flush();requested.resolve(store.data.approvals.at(-1));await pending;task.controller.signal.throwIfAborted();return'Unexpected continuation';
    }finally{team.finish(task);}
  };
  const parent=team.task(bot.id);team.begin(parent);
  const first=await team.dispatch(bot.id,writer.id,'Rejected objective'),second=await team.dispatch(bot.id,other.id,'Independent objective'),item=await requested.promise;
  await engine.approvals.respond(item.id,'deny');await settle();
  assert.equal(writerTask.controller.signal.aborted,true);assert.equal(researchTask.controller.signal.aborted,true);assert.equal(parent.controller.signal.aborted,false);assert.equal(siblingTask.controller.signal.aborted,false);
  assert.equal(first.denied,true);assert.equal(first.status,'cancelled');assert.equal(store.data.handoffs.find(item=>item.toId===researcher.id).denied,true);
  const report=team.resultTask(bot.id,first);team.begin(report);let executed=0;
  await assert.rejects(engine.guardTool(bot.id,{name:'ask_bot',execute:async()=>{executed++;return{content:[],details:{}};}}).execute('reroute',{},new AbortController().signal),/report of work stopped/);assert.equal(executed,0);team.finish(report);
  sibling.resolve();await settle();assert.equal(second.status,'done');team.finish(parent);
}));

const qnaQuestions = [{ id: 'choice', label: 'Choice', prompt: 'Choose a direction.', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] }];

test('human Q&A cancellation immediately stops its task/parallel approvals, preserving unrelated queued work', () => fixture(async ({ store, engine, bot, session, aborts }) => {
  const requested = deferred(); let task, executions = 0;
  const read = engine.guardTool(bot.id, { name: 'read_file', execute: async () => { executions++; return { content: [], details: {} }; } });
  session.prompt = async text => {
    if (text === 'Independent queued request') return;
    task = engine.collaboration.current(bot.id);
    const permission = engine.approvals.request(bot.id, 'write_file', 'Parallel action', task.controller.signal); await store.flush();
    const tool = engine.guardTool(bot.id, qnaTool(bot.id, engine.qna, () => ({ taskId: task.id, rootId: task.root.id })));
    const waiting = tool.execute('questions', { questions: qnaQuestions }, new AbortController().signal); requested.resolve(engine.qna.pendingFor(bot.id)[0]);
    const result = await waiting; assert.equal(result.details.qna.status, 'cancelled'); assert.equal(task.controller.signal.aborted, true); assert.equal(task.questionsCancelled, true);
    assert.equal(await permission, false); await assert.rejects(read.execute('next', {}, new AbortController().signal));
    await assert.rejects(engine.collaboration.dispatch(bot.id, '@docfoo', 'Reroute'), /stopped/);
  };
  const first = engine.run(bot.id, 'Cancelled objective'), rejection = assert.rejects(first, /stopped/), batch = await requested.promise;
  const next = engine.collaboration.task(bot.id), later = engine.run(bot.id, 'Independent queued request', undefined, next);
  assert.equal(engineGateway(engine, store).cancelQuestion(batch.rootId, bot.id, batch.id), true);
  assert.equal(task.controller.signal.aborted, true); assert.equal(next.controller.signal.aborted, false); assert.equal(engine.qna.pendingFor(bot.id).length, 0);
  await rejection; await later; assert.equal(executions, 0); assert.ok(aborts() > 0); assert.equal(engine.isBusy(bot.id), false);
}));

test('Q&A cancels a synchronous waiting coordinator but leaves detached siblings/other tasks alone', () => fixture(async ({ store, engine, bot }) => {
  const worker = createBot('Question worker'), sibling = createBot('Independent worker'); store.data.bots.push(worker, sibling); await store.save();
  const team = engine.collaboration, chief = team.task(bot.id), coordinator = team.task(worker.id, undefined, chief, undefined, true), child = team.task(worker.id, undefined, coordinator), other = team.task(sibling.id, undefined, chief, undefined, true);
  team.begin(chief); team.begin(child);
  const waiting = engine.qna.request(worker.id, 'scope', qnaQuestions, child.controller.signal, { rootId: child.root.id, taskId: child.id });
  engine.qna.cancel(worker.id, 'scope'); assert.equal((await waiting).status, 'cancelled');
  assert.equal(child.controller.signal.aborted, true); assert.equal(coordinator.controller.signal.aborted, true); assert.equal(chief.controller.signal.aborted, false); assert.equal(other.controller.signal.aborted, false);
  for (const task of [child, coordinator, chief, other]) team.finish(task);
  const stale = team.task(bot.id); team.begin(stale); const old = engine.qna.request(bot.id, 'old', qnaQuestions, undefined, { taskId: stale.id, rootId: stale.root.id }); team.finish(stale);
  const newer = team.task(bot.id); team.begin(newer); engine.qna.cancel(bot.id, 'old'); await old;
  assert.equal(newer.controller.signal.aborted, false); team.finish(newer);
}));

test('real offline SDK Q&A cancellation makes no further model/tool calls and retains its cancelled history card', () => fixture(async ({ root, store, engine, bot, host, session: fake }) => {
  const runtime = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: path.join(root, 'pi', 'models.json') });
  await runtime.setRuntimeApiKey('openai', 'offline-qna-cancellation'); const selected = runtime.getModel('openai', 'gpt-4o-mini');
  bot.modelKey = 'openai/gpt-4o-mini'; engine.available = [selected]; await store.save();
  const anchor = () => { const task = engine.collaboration.current(bot.id); return { taskId: task?.id, rootId: task?.root.id }; };
  let calls = 0, toolCalls = 0, fresh = false;
  const tools = [qnaTool(bot.id, engine.qna, anchor), { name: 'side_effect', label: 'Action', description: 'Fixture action', parameters: { type: 'object', properties: {} }, execute: async () => { toolCalls++; return { content: [], details: {} }; } }].map(tool => engine.guardTool(bot.id, tool));
  const { session } = await createAgentSession({ cwd: root, agentDir: path.join(root, 'pi'), modelRuntime: runtime, model: selected, sessionManager: fake.sessionManager, resourceLoader: engine.loader(bot), customTools: tools, tools: tools.map(tool => tool.name) });
  host.session = session; host.runtime = { dispose: async () => session.dispose() };
  session.agent.streamFunction = async model => {
    calls++; const message = { role: 'assistant', timestamp: Date.now(), api: model.api, provider: model.provider, model: model.id, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: fresh ? 'stop' : 'toolUse', content: fresh ? [{ type: 'text', text: 'Fresh reply' }] : calls === 1 ? [{ type: 'text', text: 'A decision is needed.' }, { type: 'toolCall', id: 'cancel-questions', name: 'qna', arguments: { questions: qnaQuestions } }] : [{ type: 'toolCall', id: 'forbidden', name: 'side_effect', arguments: {} }] };
    return { async *[Symbol.asyncIterator]() { yield { type: 'done', reason: message.stopReason, message }; }, async result() { return message; } };
  };
  const running = engine.run(bot.id, 'Ask for a decision'), rejected = assert.rejects(running, /stopped|aborted/i);
  let batch; for (let i = 0; i < 100 && !batch; i++) { batch = engine.qna.pendingFor(bot.id)[0]; if (!batch) await settle(); }
  assert.ok(batch); engine.qna.cancel(bot.id, batch.id); await rejected; await settle();
  assert.equal(calls, 1); assert.equal(toolCalls, 0); assert.equal(engine.isBusy(bot.id), false);
  const visible = toMessages(session.sessionManager.buildSessionContext().messages);
  assert.ok(visible.some(message => message.role === 'qna' && message.qna.status === 'cancelled'), 'Cancelled questions must remain in history');
  assert.equal(bot.hiddenTurnTimes?.length ?? 0, 0);
  fresh = true; assert.equal(await engine.run(bot.id, 'A new explicit request'), 'Fresh reply'); assert.equal(calls, 2); assert.equal(toolCalls, 0);
}));

test('failed delegation admission rolls back the profile/budget and releases the recipient’s task lock',()=>fixture(async({store,engine,bot})=>{
  const worker=createBot('Worker');store.data.bots.push(worker);await store.save();
  const team=engine.collaboration,parent=team.task(bot.id);team.begin(parent);const before=JSON.stringify(store.data),revision=store.revision;
  blockWrites(store.file);await assert.rejects(team.dispatch(bot.id,worker.id,'Not started'));
  assert.equal(JSON.stringify(store.data),before);assert.equal(store.revision,revision);assert.equal(parent.root.requests,0);assert.equal(team.tasks.size,1);assert.equal(engine.isBusy(worker.id),false);
  unblockWrites(store.file);team.finish(parent);
}));

test('failed delegated completion/notification writes do not strand transport background state or replay work',()=>fixture(async({store,engine,bot,reports})=>{
  const worker=createBot('Worker');store.data.bots.push(worker);await store.save();
  const team=engine.collaboration,parent=team.task(bot.id);team.begin(parent);const save=store.writer.commit;let calls=0;
  engine.run=async(_id,_text,_images,task)=>{try{team.begin(task);calls++;store.writer.commit=()=>{throw new Error('completion disk failed');};return'Durable work already completed';}finally{team.finish(task);}};
  const exchange=await team.dispatch(bot.id,worker.id,'Completed work');team.finish(parent);await settle();
  assert.equal(exchange.status,'done');assert.equal(exchange.reportStatus,'failed');assert.match(exchange.reportError,/disk failed/);assert.equal(engine.hasBackgroundWork(exchange.rootId),false);assert.equal(engine.chiefInbox.busy,false);assert.equal(calls,1);assert.equal(reports.length,1);store.writer.commit=save;
}));

test('owner-aware cancellation preserves another task’s approval even when it names the same execution bot', () => fixture(async ({store,engine,bot})=>{
  const worker=createBot('Worker');store.data.bots.push(worker);await store.save();
  const chief=engine.collaboration.task(bot.id),task=engine.collaboration.task(worker.id);engine.collaboration.begin(chief);engine.collaboration.begin(task);
  const independent=engine.approvals.request(worker.id,'create_routine','Chief’s independent proposal',undefined,undefined,undefined,'',{rootId:chief.root.id,taskId:chief.id});await store.flush();const other=store.data.approvals.at(-1);
  task.controller.signal.addEventListener('abort',()=>engine.abortSession(worker.id,task),{once:true});
  const pending=engine.approvals.request(worker.id,'write_file','Worker’s task',task.controller.signal);await store.flush();await engine.approvals.respond(store.data.approvals.at(-1).id,'deny');
  assert.equal(await pending,false);assert.equal(other.status,'pending');assert.equal(chief.controller.signal.aborted,false);
  await engine.approvals.respond(other.id,'allow');assert.equal(await independent,true);engine.collaboration.finish(task);engine.collaboration.finish(chief);
}));
