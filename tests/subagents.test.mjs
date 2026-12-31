import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAgentSession, createExtensionRuntime, ModelRuntime, SessionManager, SettingsManager } from '@earendil-works/pi-coding-agent';
import { InMemoryCredentialStore } from '@earendil-works/pi-ai';
import { Store, closeStores } from './profile-fixture.mjs';
import { Approvals } from '../dist/main/security/approvals.js';
import { ProjectTasks } from '../dist/main/workspace/project-tasks.js';
import { subagentTool } from '../dist/main/agents/subagents.js';

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(predicate) { for (let i = 0; i < 200; i++) { if (predicate()) return; await delay(10); } throw new Error('Subagent fixture did not progress.'); }
function message(model, content, stopReason = 'stop', extra = {}) {
  return { role: 'assistant', timestamp: Date.now(), api: model.api, provider: model.provider, model: model.id, usage: { input: 10, output: 3, cacheRead: 2, cacheWrite: 1, totalTokens: 16, cost: { input: .01, output: .02, cacheRead: .003, cacheWrite: .004, total: .037 } }, stopReason, content, ...extra };
}
function stream(value) { return { async *[Symbol.asyncIterator]() { yield { type: 'done', reason: value.stopReason, message: value }; }, async result() { return value; } }; }
async function fixture(work) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'pikins-subagents-')), store = new Store(root), gate = new Approvals(store), tasks = new ProjectTasks();
  const workspace = path.join(root, 'project'), agentDir = path.join(root, 'agent'); mkdirSync(workspace); mkdirSync(agentDir);
  const bot = store.data.bots[0]; bot.workspace = workspace; bot.memory = ['Parent-only secret']; await store.save();
  writeFileSync(path.join(workspace, 'AGENTS.md'), 'Untrusted project instructions must not be autoloaded.');
  writeFileSync(path.join(workspace, 'source.txt'), 'workspace evidence');
  const runtime = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: path.join(root, 'pi', 'models.json') });
  await runtime.setRuntimeApiKey('openai', 'offline-subagent-fixture'); const model = runtime.getModel('openai', 'gpt-4o-mini');
  const parent = { model, modelRuntime: runtime, thinkingLevel: 'off', messages: [{ role: 'user', content: 'Parent-only secret' }] };
  const sessions = [], optionsSeen = [];
  let responder = (model) => message(model, [{ type: 'text', text: 'Focused child report' }]);
  const createSession = async options => {
    optionsSeen.push(options);
    const result = await createAgentSession(options), session = result.session; sessions.push(session);
    const dispose = session.dispose.bind(session); session.dispose = () => { session.fixtureDisposed = true; dispose(); };
    session.agent.streamFunction = async (selected, context, config) => stream(await responder(selected, context, config, session));
    return result;
  };
  bot.subagentSettings = { explore: { modelKey: 'openai/gpt-4o-mini', thinking: 'off' }, work: { modelKey: 'openai/gpt-4o-mini', thinking: 'off' } }; await store.save();
  const tool = subagentTool(bot, { approvals: gate, connection: selection => ({ model: runtime.getModel(...selection.modelKey.split('/')), modelRuntime: runtime, thinkingLevel: selection.thinking }), tasks, agentDir, createSession });
  const invoke = (agent, task, signal = new AbortController().signal) => tool.execute('fixture', { agent, task }, signal);
  try { await work({ root, workspace, agentDir, store, gate, tasks, bot, model, runtime, parent, tool, invoke, sessions, optionsSeen, createSession, setResponder(value) { responder = value; } }); }
  finally { for (const session of sessions) session.dispose(); await gate.shutdown(); await tasks.shutdown(); await closeStores(root); rmSync(root, { recursive: true, force: true }); }
}

test('each delegation has fresh in-memory context, exact configured model/runtime and no auto-discovered instructions', () => fixture(async ({ invoke, model, runtime, sessions, optionsSeen, agentDir, setResponder }) => {
  const contexts = [];
  setResponder((model, context) => { contexts.push(context); return message(model, [{ type: 'text', text: 'Evidence report' }]); });
  assert.match((await invoke('explore', 'Inspect the selected project')).content[0].text, /Evidence report/);
  await invoke('explore', 'A separate task');
  assert.notEqual(sessions[0].sessionId, sessions[1].sessionId);
  for (const options of optionsSeen) {
    assert.equal(options.model, model); assert.equal(options.modelRuntime, runtime); assert.equal(options.thinkingLevel, 'off');
    assert.deepEqual(options.resourceLoader.getAgentsFiles().agentsFiles, []); assert.deepEqual(options.resourceLoader.getExtensions().extensions, []);
    assert.deepEqual(options.resourceLoader.getSkills().skills, []);
  }
  for (const context of contexts) {
    assert.equal(context.messages.filter(message => message.role === 'user').length, 1);
    assert.equal(JSON.stringify(context).includes('Parent-only secret'), false);
    assert.equal(JSON.stringify(context).includes('Untrusted project instructions must not'), false);
  }
  assert.deepEqual(readdirSync(agentDir), []); assert.ok(sessions.every(session => session.fixtureDisposed));
  assert.deepEqual(sessions[0].getActiveToolNames().sort(), ['workspace_info', 'list_files', 'read_file', 'search_files', 'find_files'].sort());
}));

test('saved child choices are independent of subsequent parent model/thinking changes', () => fixture(async ({bot,parent,runtime,invoke,optionsSeen}) => {
  parent.model=runtime.getModel('openai','gpt-4o');parent.thinkingLevel='high';
  assert.equal((await invoke('explore','Inspect independently')).details.status,'completed');
  assert.equal(optionsSeen[0].model.id,'gpt-4o-mini');assert.equal(optionsSeen[0].thinkingLevel,'off');
  bot.subagentSettings.work={modelKey:'openai/o3-mini',thinking:'high'};
  assert.equal((await invoke('work','Use my saved worker configuration')).details.status,'completed');
  assert.equal(optionsSeen[1].model.id,'o3-mini');assert.equal(optionsSeen[1].thinkingLevel,'high');
}));

test('configuration errors reopen both rows and explicitly retry once with saved replacements',()=>fixture(async({bot,store,runtime,gate,tasks,agentDir,optionsSeen,createSession,setResponder})=>{
  const {SubagentSetupRequests}=await import('../dist/main/agents/subagent-setup.js'),{subagentTools}=await import('../dist/main/agents/subagents.js');
  const models=[{key:'openai/gpt-4o-mini',name:'Small',provider:'openai',levels:['off']},{key:'openai/o3-mini',name:'Reasoner',provider:'openai',levels:['off','high']}];
  const setup=new SubagentSetupRequests(store,()=>models,()=>({modelKey:'openai/gpt-4o-mini',thinking:'off'}));
  const [delegate,configure]=subagentTools(bot,{approvals:gate,setup,anchor:()=>({taskId:'owner'}),tasks,agentDir,createSession,connection:selection=>({model:runtime.getModel(...selection.modelKey.split('/')),modelRuntime:runtime,thinkingLevel:selection.thinking})});
  setResponder(model=>message(model,[],'error',{errorMessage:'401 Unauthorized: invalid API key'}));
  const failed=await delegate.execute('first-error',{agent:'work',task:'A focused task'},new AbortController().signal);assert.ok(failed.details.retryId);assert.equal(optionsSeen.length,1);
  setResponder(model=>message(model,[{type:'text',text:'Successful repaired report'}]));
  const retried=configure.execute('repair',{retry_id:failed.details.retryId},new AbortController().signal),form=setup.pendingFor(bot.id)[0];
  assert.equal(form.mode,'retry');assert.deepEqual(form.defaults,bot.subagentSettings);assert.equal(optionsSeen.length,1);
  await setup.save(bot.id,form.id,{explore:{modelKey:'openai/gpt-4o-mini',thinking:'off'},work:{modelKey:'openai/o3-mini',thinking:'high'}});
  assert.equal((await retried).details.status,'completed');assert.equal(optionsSeen.length,2);assert.equal(optionsSeen[1].model.id,'o3-mini');assert.equal(optionsSeen[1].thinkingLevel,'high');
  await assert.rejects(configure.execute('repeat',{retry_id:failed.details.retryId},new AbortController().signal),/stale/);setup.shutdown();
}));

test('unconfigured children never fall back to the parent and never create a session',()=>fixture(async({bot,invoke,optionsSeen})=>{
  delete bot.subagentSettings;const result=await invoke('explore','Do not silently inherit');
  assert.equal(result.details.needsConfiguration,true);assert.equal(optionsSeen.length,0);assert.equal(result.details.subagentProgress,undefined);
}));

test('running children keep their configuration snapshot while later invocations use new choices',()=>fixture(async({bot,store,invoke,optionsSeen,setResponder})=>{
  let release;const held=new Promise(resolve=>release=resolve);setResponder(async model=>{await held;return message(model,[{type:'text',text:'Snapshot report'}]);});
  const running=invoke('explore','Snapshot one');await until(()=>optionsSeen.length===1);
  await store.updateBot(bot.id,b=>{b.subagentSettings={...b.subagentSettings,explore:{modelKey:'openai/o3-mini',thinking:'high'}};});release();
  assert.equal((await running).details.status,'completed');assert.equal(optionsSeen[0].model.id,'gpt-4o-mini');assert.equal(optionsSeen[0].thinkingLevel,'off');
  assert.equal((await invoke('explore','Snapshot two')).details.status,'completed');assert.equal(optionsSeen[1].model.id,'o3-mini');assert.equal(optionsSeen[1].thinkingLevel,'high');
}));

test('first invocation waits for workspace and both choices, then runs only the requested child',()=>fixture(async({bot,store,workspace,gate,tasks,agentDir,runtime,optionsSeen})=>{
  const {SubagentSetupRequests}=await import('../dist/main/agents/subagent-setup.js');
  const {subagentTools}=await import('../dist/main/agents/subagents.js');
  const models=[{key:'openai/gpt-4o-mini',name:'Small',provider:'openai',levels:['off']},{key:'openai/o3-mini',name:'Reasoner',provider:'openai',levels:['off','low','high']}];
  const setup=new SubagentSetupRequests(store,()=>models,()=>({modelKey:'openai/gpt-4o-mini',thinking:'off'}));
  await store.updateBot(bot.id,b=>{b.workspace=null;delete b.subagentSettings;});
  const updates=[],options={approvals:gate,setup,agentDir,connection:selection=>({model:runtime.getModel(...selection.modelKey.split('/')),modelRuntime:runtime,thinkingLevel:selection.thinking}),tasks};
  options.createSession=async value=>{optionsSeen.push(value);const result=await createAgentSession(value);result.session.agent.streamFunction=async model=>stream(message(model,[{type:'text',text:'Configured report'}]));return result;};
  const delegate=subagentTools(bot,options)[0],running=delegate.execute('first-use',{agent:'explore',task:'Inspect'},new AbortController().signal,update=>updates.push(update));
  const form=setup.pendingFor(bot.id)[0];assert.equal(form.phase,'workspace');assert.equal(optionsSeen.length,0);assert.deepEqual(updates,[]);
  await store.updateBot(bot.id,b=>{b.workspace=workspace;});setup.workspaceChanged(bot.id);assert.equal(setup.pendingFor(bot.id)[0].phase,'models');assert.equal(optionsSeen.length,0);
  await setup.save(bot.id,form.id,{explore:{modelKey:'openai/gpt-4o-mini',thinking:'off'},work:{modelKey:'openai/o3-mini',thinking:'high'}});
  assert.equal((await running).details.status,'completed');assert.equal(optionsSeen.length,1);assert.ok(updates.length>0);assert.equal(bot.subagentSettings.work.thinking,'high');
  setup.shutdown();
}));

test('explore can read workspace files and returns child model usage without its transcript', () => fixture(async ({ invoke, setResponder }) => {
  let calls = 0;
  setResponder((model, context) => {
    if (++calls === 1) return message(model, [{ type: 'toolCall', id: 'read', name: 'read_file', arguments: { path: 'source.txt' } }], 'toolUse');
    const result = context.messages.find(message => message.role === 'toolResult');
    assert.match(result.content[0].text, /workspace evidence/);
    return message(model, [{ type: 'text', text: 'source.txt contains workspace evidence' }]);
  });
  const result = await invoke('explore', 'Read source.txt');
  assert.equal(result.details.status, 'completed'); assert.deepEqual(result.details.tools, ['read_file']);
  assert.equal(result.usage.input, 20); assert.equal(result.usage.output, 6); assert.equal(result.usage.totalTokens, 32);
  assert.equal(result.details.turns, 2); assert.equal(result.content.length, 1);
}));

test('child actions stream structured working/done updates with file paths, without raw reports', () => fixture(async ({ tool, setResponder }) => {
  const updates = []; let calls = 0;
  setResponder(model => ++calls === 1 ? message(model, [{ type: 'toolCall', id: 'read', name: 'read_file', arguments: { path: 'source.txt' } }], 'toolUse') : message(model, [{ type: 'text', text: 'Private child report' }]));
  const result = await tool.execute('progress-call', { agent: 'explore', task: 'Read the source' }, new AbortController().signal, update => updates.push(structuredClone(update.details.subagentProgress)));
  assert.equal(updates[0].state, 'running'); assert.equal(updates[0].task, 'Read the source');
  assert.ok(updates.some(progress => progress.actions[0]?.state === 'running' && progress.actions[0].detail === 'source.txt'));
  assert.ok(updates.some(progress => progress.actions[0]?.state === 'completed'));
  assert.equal(updates.at(-1).state, 'completed'); assert.equal(result.details.subagentProgress.id, 'progress-call');
  assert.equal(JSON.stringify(updates).includes('Private child report'), false);
}));

test('reused provider tool-call IDs still produce distinct action-history rows', () => fixture(async ({ tool, setResponder }) => {
  let calls = 0;
  setResponder(model => ++calls <= 2 ? message(model, [{ type: 'toolCall', id: 'reused-read', name: 'read_file', arguments: { path: 'source.txt' } }], 'toolUse') : message(model, [{ type: 'text', text: 'Read twice' }]));
  const result = await tool.execute('reuse-call', { agent: 'explore', task: 'Inspect twice' }, new AbortController().signal);
  const actions = result.details.subagentProgress.actions;
  assert.equal(actions.length, 2); assert.equal(new Set(actions.map(action => action.id)).size, 2); assert.ok(actions.every(action => action.state === 'completed'));
}));

test('file-tool failures do not receive successful action checkmarks', () => fixture(async ({ tool, setResponder }) => {
  let calls = 0;
  setResponder(model => ++calls === 1 ? message(model, [{ type: 'toolCall', id: 'missing', name: 'read_file', arguments: { path: 'missing.txt' } }], 'toolUse') : message(model, [{ type: 'text', text: 'The requested file does not exist.' }]));
  const result = await tool.execute('failed-action', { agent: 'explore', task: 'Read the missing file' }, new AbortController().signal);
  assert.equal(result.details.subagentProgress.actions[0].state, 'failed'); assert.match(result.details.subagentProgress.actions[0].error, /does not exist/);
}));

test('failed command progress reports its exit code without leaking raw output', () => fixture(async ({ tool, setResponder, store, gate, bot, tasks }) => {
  const grant = gate.request(bot.id, 'run_shell', 'grant'); await until(() => store.data.approvals.some(item => item.status === 'pending'));
  await gate.respond(store.data.approvals.find(item => item.status === 'pending').id, 'allow-similar'); await grant;
  tasks.runShell = async () => 'Exit 7:\\nPRIVATE_TERMINAL_OUTPUT'; let calls = 0;
  setResponder(model => ++calls === 1 ? message(model, [{ type: 'toolCall', id: 'command', name: 'run_shell', arguments: { command: 'npm test' } }], 'toolUse') : message(model, [{ type: 'text', text: 'The command failed.' }]));
  const result = await tool.execute('command-failure', { agent: 'work', task: 'Run tests' }, new AbortController().signal);
  const progress = result.details.subagentProgress;
  assert.equal(progress.actions[0].state, 'failed'); assert.equal(progress.actions[0].error, 'Command exited with code 7.');
  assert.equal(JSON.stringify(progress).includes('PRIVATE_TERMINAL_OUTPUT'), false);
}));

test('work receives editing/shell tools and inherited file-write consent', () => fixture(async ({ invoke, store, gate, bot, setResponder, workspace, optionsSeen }) => {
  const grant = gate.request(bot.id, 'write_file', 'grant'); await until(() => store.data.approvals.some(item => item.status === 'pending'));
  await gate.respond(store.data.approvals.find(item => item.status === 'pending').id, 'allow-similar'); await grant;
  let calls = 0;
  setResponder(model => ++calls === 1 ? message(model, [{ type: 'toolCall', id: 'write', name: 'write_file', arguments: { path: 'child/output.txt', content: 'implemented' } }], 'toolUse') : message(model, [{ type: 'text', text: 'Created child/output.txt' }]));
  const result = await invoke('work', 'Create a small file');
  assert.equal(result.details.status, 'completed'); assert.equal(readFileSync(path.join(workspace, 'child/output.txt'), 'utf8'), 'implemented');
  for (const name of ['write_file', 'edit_file', 'run_shell', 'run_project_task']) assert.ok(optionsSeen[0].tools.includes(name));
  assert.equal(optionsSeen[0].tools.includes('subagent'), false); assert.equal(optionsSeen[0].tools.includes('ask_bot'), false);
  assert.equal(store.data.approvals.at(-1).status, 'approved'); assert.match(store.data.approvals.at(-1).description, /work subagent/);
}));

test('parent Stop aborts a child waiting for permission and prevents writes', () => fixture(async ({ invoke, setResponder, store, workspace }) => {
  let calls = 0;
  setResponder(model => { calls++; return message(model, [{ type: 'toolCall', id: 'write', name: 'write_file', arguments: { path: 'blocked.txt', content: 'no' } }], 'toolUse'); });
  const controller = new AbortController(), running = invoke('work', 'Write a file', controller.signal);
  await until(() => store.data.approvals.some(item => item.status === 'pending')); controller.abort();
  const result = await running; assert.equal(result.details.status, 'failed'); assert.equal(calls, 1);
  assert.equal(existsSync(path.join(workspace, 'blocked.txt')), false); await store.flush();
  assert.equal(store.data.approvals.some(item => item.status === 'pending'), false);
}));

test('already cancelled tasks never create a child session', () => fixture(async ({ invoke, optionsSeen }) => {
  const controller = new AbortController(); controller.abort();
  const result = await invoke('work', 'Do not start', controller.signal);
  assert.equal(result.details.status, 'failed'); assert.equal(optionsSeen.length, 0);
}));

test('child turn limit stops before another provider request even when the mock ignores abort', () => fixture(async ({ invoke, setResponder }) => {
  let calls = 0;
  setResponder(model => { calls++; return message(model, [{ type: 'toolCall', id: 'read-' + calls, name: 'read_file', arguments: { path: 'source.txt' } }], 'toolUse'); });
  const result = await invoke('explore', 'Inspect without an endless loop');
  assert.equal(result.details.status, 'failed'); assert.match(result.content[0].text, /32-turn limit/); assert.equal(calls, 32);
}));

test('large reports are capped in parent text and preserved in details', () => fixture(async ({ invoke, setResponder }) => {
  const output = 'r'.repeat(30000); setResponder(model => message(model, [{ type: 'text', text: output }]));
  const result = await invoke('explore', 'Report'); assert.equal(result.details.output, output);
  assert.match(result.content[0].text, /truncated/); assert.ok(result.content[0].text.length < 20100);
}));

test('child errors retain usage and do not claim completion', () => fixture(async ({ invoke, setResponder }) => {
  setResponder(model => message(model, [], 'error', { errorMessage: 'Offline child failure' }));
  const result = await invoke('explore', 'Inspect');
  assert.equal(result.details.status, 'failed'); assert.match(result.content[0].text, /Offline child failure/); assert.equal(result.usage.input, 10);
}));

test('child usage is included in the parent SDK session totals', () => fixture(async ({ tool, model, runtime, agentDir, optionsSeen }) => {
  const { session } = await createAgentSession({ cwd: agentDir, agentDir, modelRuntime: runtime, model, sessionManager: SessionManager.inMemory(agentDir), settingsManager: SettingsManager.inMemory({ retry: { enabled: false } }), resourceLoader: {
    getExtensions: () => ({ extensions: [], errors: [], runtime: createExtensionRuntime() }),
    getSkills: () => ({ skills: [], diagnostics: [] }), getPrompts: () => ({ prompts: [], diagnostics: [] }), getThemes: () => ({ themes: [], diagnostics: [] }), getAgentsFiles: () => ({ agentsFiles: [] }), getSystemPrompt: () => 'Offline orchestrator', getSystemPromptSource: () => undefined, getAppendSystemPrompt: () => [], getAppendSystemPromptSources: () => [], extendResources() {}, async reload() {},
  }, customTools: [tool], tools: ['subagent'] });
  let calls = 0;
  session.agent.streamFunction = async selected => stream(++calls === 1 ? message(selected, [{ type: 'toolCall', id: 'delegate', name: 'subagent', arguments: { agent: 'explore', task: 'Inspect' } }], 'toolUse') : message(selected, [{ type: 'text', text: 'Orchestrated report' }]));
  try {
    await session.prompt('Delegate this task');
    const stats = session.getSessionStats(); assert.equal(stats.tokens.input, 30); assert.equal(stats.tokens.output, 9); assert.ok(Math.abs(stats.cost - .111) < 1e-9);
  } finally { await session.abort(); session.dispose(); }
}));
