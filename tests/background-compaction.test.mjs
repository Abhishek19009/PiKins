import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { mkdtempSync, mkdirSync, existsSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
const electron = new URL('./fixtures/electron-stub.mjs', import.meta.url).href;
registerHooks({ resolve(specifier, context, next) { return specifier === 'electron' ? { url: electron, shortCircuit: true } : next(specifier, context); } });
const { Engine } = await import('../dist/main/agents/engine.js');
const { Store, createBot, closeStores } = await import('./profile-fixture.mjs');
const { ModelRuntime } = await import('@earendil-works/pi-coding-agent');
const { compactSnapshot } = await import('../dist/main/chat/compaction/background-compaction.js');
const { DEFAULT_COMPACTION_TOKENS: BACKGROUND_COMPACTION_TOKENS, COMPACTION_THRESHOLDS } = await import('../dist/shared/app/compaction.js');
const { configureMemoryLearning } = await import('../dist/shared/chat/memory/memory.js');
const assistant = (text, tokens = 100) => ({ role: 'assistant', content: [{ type: 'text', text }], timestamp: Date.now(), stopReason: 'stop', api: 'openai-completions', provider: 'openai', model: 'gpt-4o-mini', usage: { input: tokens, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: tokens, cost: { input: .009, output: .001, cacheRead: 0, cacheWrite: 0, total: .01 } } });
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const view = (engine, id) => engine.snapshot().views.find(item => item.bot.id === id);
async function until(predicate) { for (let n = 0; n < 1500; n++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 10)); } throw new Error('Background operation did not settle.'); }
async function settled(engine) { await until(() => !engine.compactionJobs.size && !engine.archiving.size); await engine.historyPending.get(engine.store?.data.activeBotId); }
function foreground(host, tokens = BACKGROUND_COMPACTION_TOKENS, gate) {
  host.session.prompt = async function(text) {
    this.sessionManager.appendMessage({ role: 'user', content: text, timestamp: Date.now() });
    if (gate) await gate.promise;
    this.sessionManager.appendMessage(assistant(`Reply to ${text}`, tokens)); this.refreshContext();
  };
}
function summaryControl(engine, kept) {
  const gate = deferred(), calls = [];
  engine.summarizeSnapshot = async (session, entries, loader, signal) => {
    calls.push({ session, entries, signal }); await gate.promise;
    return { summary: 'PRIVATE SNAPSHOT SUMMARY', firstKeptEntryId: kept, tokensBefore: BACKGROUND_COMPACTION_TOKENS, usage: assistant('').usage };
  };
  return { gate, calls };
}
async function fixture(work) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'background-compaction-')), store = new Store(root), engine = new Engine(store, {}, root, path.join(root, 'docfoo-home'));
  const bot = store.data.bots[0], agentDir = path.join(root, 'pi'); mkdirSync(agentDir, { recursive: true });
  const fetch = globalThis.fetch; globalThis.fetch = async () => { throw new Error('Background tests cannot contact a provider.'); };
  const reports = []; engine.onAlert = (_title, message) => reports.push(message); engine.browser = () => ({ getTabs: () => [], isPrivate: () => false });
  const runtime = await ModelRuntime.create({ authPath: path.join(agentDir, 'auth.json'), modelsPath: path.join(agentDir, 'models.json') }); await runtime.setRuntimeApiKey('openai', 'offline-only');
  const model = runtime.getModel('openai', 'gpt-4o-mini'); engine.modelRuntime = runtime; engine.available = [model];
  await store.updateBot(bot.id, bot => { bot.modelKey = 'openai/gpt-4o-mini'; configureMemoryLearning(bot, false); });
  const host = await engine.getHost(bot.id), manager = host.session.sessionManager;
  manager.appendMessage({ role: 'user', content: 'Old visible request', timestamp: 1 }); manager.appendMessage(assistant('Old visible reply'));
  manager.appendMessage({ role: 'toolResult', toolName: 'web_search', toolCallId: 'call', isError: false, timestamp: 3, content: [{ type: 'text', text: 'RAW TOOL '.repeat(30000) }] });
  const kept = manager.appendMessage({ role: 'user', content: 'Kept request', timestamp: 4 }); manager.appendMessage(assistant('Kept reply')); host.session.refreshContext();
  try { await work({ root, store, engine, bot, host, kept, runtime, reports }); }
  finally {
    globalThis.fetch = fetch;
    if (!engine.disposed) await engine.shutdownForUpdate();
    await closeStores(root); rmSync(root, { recursive: true, force: true });
  }
}

test('default 232K is current context, not cumulative tokens; one asynchronous snapshot preserves all newer turns', () => fixture(async ({ engine, bot, host, kept, reports }) => {
  const control = summaryControl(engine, kept), file = host.session.sessionFile, original = host.session;
  try {
    foreground(host, BACKGROUND_COMPACTION_TOKENS - 1); await engine.run(bot.id, 'Below threshold');
    assert.equal(control.calls.length, 0); assert.ok(view(engine, bot.id).usage.input > BACKGROUND_COMPACTION_TOKENS);
    foreground(host, BACKGROUND_COMPACTION_TOKENS); await engine.run(bot.id, 'At threshold');
    assert.equal(control.calls.length, 1); assert.equal(engine.isBusy(bot.id), false); assert.equal(view(engine, bot.id).trimming, true); assert.equal(view(engine, bot.id).busy, false); assert.equal(engine.canBackup(), false);
    const snapshot = control.calls[0].entries.map(entry => entry.id);
    foreground(host, BACKGROUND_COMPACTION_TOKENS + 100); assert.equal(await engine.run(bot.id, 'Arrived while summarizing'), 'Reply to Arrived while summarizing');
    assert.equal(control.calls.length, 1); assert.equal(host.session, original); assert.equal(bot.transcript, undefined);
    const turnGate = deferred(); foreground(host, BACKGROUND_COMPACTION_TOKENS + 200, turnGate);
    const running = engine.run(bot.id, 'Active when summary finishes'); await until(() => engine.activeRuns.has(bot.id));
    const cost = view(engine, bot.id).usage.cost;
    control.gate.resolve(); await until(() => !engine.compactionJobs.size);
    assert.equal(bot.transcript, undefined); assert.equal(host.pendingArchive, undefined); assert.equal(existsSync(file), true);
    assert.deepEqual(control.calls[0].entries.map(entry => entry.id), snapshot);
    turnGate.resolve(); await running;
    assert.equal(engine.archiving.has(bot.id), true); assert.equal(view(engine, bot.id).busy, false);
    await settled(engine); await engine.ensureHistory(bot.id);
    assert.ok(bot.transcript); assert.notEqual(host.session, original); assert.equal(existsSync(file), false); assert.equal(view(engine, bot.id).trimming, false);
    for (const text of ['Arrived while summarizing', 'Active when summary finishes']) assert.ok(host.session.messages.some(message => message.role === 'user' && message.content === text));
    assert.ok(host.session.messages.some(message => message.role === 'compactionSummary' && message.summary === 'PRIVATE SNAPSHOT SUMMARY'));
    assert.ok(!readFileSync(bot.sessionFile, 'utf8').includes('RAW TOOL'));
    assert.equal(view(engine, bot.id).usage.cost, cost + .02);
    assert.ok(view(engine, bot.id).usage.contextTokens < BACKGROUND_COMPACTION_TOKENS);
    assert.ok(view(engine, bot.id).messages.some(message => message.text === 'Old visible request'));
    assert.ok(!JSON.stringify(view(engine, bot.id).messages).includes('PRIVATE SNAPSHOT SUMMARY')); assert.deepEqual(reports, []);
  } finally { control.gate.resolve(); }
}));

for (const thresholdTokens of COMPACTION_THRESHOLDS) {
  test(`saved ${thresholdTokens / 1000}K triggers at the exact threshold, without cumulative-token triggering`, () => fixture(async ({ engine, store, bot, host, kept }) => {
    await store.transaction(() => { store.data.compaction = { thresholdTokens }; });
    const control = summaryControl(engine, kept);
    try {
      foreground(host, thresholdTokens - 1); await engine.run(bot.id, 'Just below selected threshold');
      assert.equal(control.calls.length, 0);
      foreground(host, thresholdTokens); await engine.run(bot.id, 'Selected threshold');
      assert.equal(control.calls.length, 1); assert.equal(engine.isBusy(bot.id), false);
      assert.equal(control.calls[0].signal.aborted, false);
    } finally { control.gate.resolve(); await settled(engine); }
  }));
}

test('changing the global setting affects the next reply, not a snapshot already in progress', () => fixture(async ({ engine, store, bot, host, kept }) => {
  const control = summaryControl(engine, kept);
  try {
    foreground(host, 116000); await engine.run(bot.id, 'Below initial default'); assert.equal(control.calls.length, 0);
    await store.transaction(() => { store.data.compaction = { thresholdTokens: 58000 }; });
    foreground(host, 58000); await engine.run(bot.id, 'New threshold'); assert.equal(control.calls.length, 1);
    await store.transaction(() => { store.data.compaction = { thresholdTokens: 928000 }; });
    assert.equal(control.calls[0].signal.aborted, false);
    control.gate.resolve(); await settled(engine); assert.ok(bot.transcript);
  } finally { control.gate.resolve(); }
}));

test('the real SDK compactor runs on an isolated in-memory snapshot with unchanged settings, usage and auth', () => fixture(async ({ engine, host, runtime }) => {
  host.session.settingsManager.applyOverrides({ compaction: { keepRecentTokens: 20 }, retry: { enabled: false } });
  const source = host.session, file = source.sessionFile, before = readFileSync(file, 'utf8'), leaf = source.sessionManager.getLeafId();
  let calls = 0, request;
  runtime.streamSimple = (model, context, options) => {
    calls++; request = { model, context, options }; const message = assistant('Native snapshot summary');
    return { async *[Symbol.asyncIterator]() { yield { type: 'done', reason: 'stop', message }; }, async result() { return message; } };
  };
  source.abort = async () => { throw new Error('Background work must not abort the live session.'); };
  const result = await compactSnapshot(source, source.sessionManager.getBranch(), engine.loader(engine.store.bot(host.botId)), new AbortController().signal);
  assert.equal(calls, 1); assert.equal(result.summary, 'Native snapshot summary'); assert.equal(result.usage.cost.total, .01);
  assert.equal(request.model.id, source.model.id); assert.equal(request.options.apiKey, 'offline-only'); assert.deepEqual(request.context.tools ?? [], []);
  assert.equal(source.sessionManager.getLeafId(), leaf); assert.equal(readFileSync(file, 'utf8'), before); assert.ok(!source.messages.some(message => message.role === 'compactionSummary'));
  delete source.abort;
}));

test('native background compaction cancellation never touches the foreground context', () => fixture(async ({ engine, host, runtime }) => {
  const started = deferred(), controller = new AbortController(), source = host.session;
  const file = source.sessionFile, before = readFileSync(file, 'utf8'); let signal;
  runtime.streamSimple = (_model, _context, options) => {
    signal = options.signal; started.resolve();
    const message = { ...assistant(''), stopReason: 'aborted' };
    return { async *[Symbol.asyncIterator]() {}, async result() { if (!signal.aborted) await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true })); return message; } };
  };
  const pending = compactSnapshot(source, source.sessionManager.getBranch(), engine.loader(engine.store.bot(host.botId)), controller.signal);
  const rejected = assert.rejects(pending, /abort|cancel/i); await started.promise; controller.abort(); await rejected;
  assert.equal(signal.aborted, true); assert.equal(source.isIdle, true); assert.equal(readFileSync(file, 'utf8'), before);
  assert.ok(!source.messages.some(message => message.role === 'compactionSummary'));
}));

test('sends stay available during the short checkpoint rotation and use the rebound session', () => fixture(async ({ engine, bot, host, kept }) => {
  const control = summaryControl(engine, kept), original = host.session, nativeSwitch = host.runtime.switchSession.bind(host.runtime);
  host.runtime.switchSession = async (...args) => { const result = await nativeSwitch(...args); foreground(host, 100); return result; };
  try {
    foreground(host); await engine.run(bot.id, 'Threshold'); control.gate.resolve(); await until(() => engine.archiving.has(bot.id));
    assert.equal(view(engine, bot.id).busy, false); assert.equal(view(engine, bot.id).trimming, true);
    const reply = engine.run(bot.id, 'Sent during checkpoint rotation');
    assert.equal(await reply, 'Reply to Sent during checkpoint rotation'); await settled(engine);
    assert.notEqual(host.session, original); assert.ok(host.session.messages.some(message => message.role === 'user' && message.content === 'Sent during checkpoint rotation'));
    await engine.ensureHistory(bot.id); assert.equal(view(engine, bot.id).messages.find(message => message.text === 'Sent during checkpoint rotation').readOnly, undefined);
  } finally { control.gate.resolve(); }
}));

for (const change of ['undo', 'model', 'thinking', 'reset', 'overflow']) {
  test(`${change} invalidates a pending snapshot without blocking the action or accepting a late summary`, () => fixture(async ({ engine, bot, host, kept }) => {
    const control = summaryControl(engine, kept);
    try {
      foreground(host); await engine.run(bot.id, 'Editable threshold query'); assert.equal(engine.isBusy(bot.id), false);
      const target = host.session.sessionManager.getBranch().find(entry => entry.type === 'message' && entry.message.role === 'user' && entry.message.content === 'Editable threshold query').id;
      if (change === 'undo') await engine.undo(bot.id, target);
      if (change === 'model') await engine.setModel(bot.id, 'openai/gpt-4o-mini');
      if (change === 'thinking') await engine.setThinking(bot.id, 'off');
      if (change === 'reset') { engine.resetBot(bot.id); await engine.retiring.get(bot.id); }
      if (change === 'overflow') host.session._emit({ type: 'compaction_start', reason: 'overflow' });
      assert.equal(control.calls[0].signal.aborted, true); assert.equal(engine.backgroundCompactions.size, 0);
      control.gate.resolve(); await settled(engine);
      assert.equal(bot.transcript, undefined); assert.ok(!host.session.sessionManager.getBranch().some(entry => entry.type === 'compaction'));
    } finally { control.gate.resolve(); }
  }));
}

test('failed replies do not trigger trimming; summary failures keep context and retry quietly after cooldown', () => fixture(async ({ engine, bot, host, kept, reports }) => {
  let calls = 0; engine.summarizeSnapshot = async () => { calls++; throw new Error('Provider unavailable'); };
  host.session.prompt = async function(text) { this.sessionManager.appendMessage({ role: 'user', content: text, timestamp: 20 }); this.sessionManager.appendMessage({ ...assistant(''), stopReason: 'error', errorMessage: 'Turn failed' }); this.refreshContext(); };
  await assert.rejects(engine.run(bot.id, 'Failed turn'), /Turn failed/); assert.equal(calls, 0);
  foreground(host); await engine.run(bot.id, 'First failure'); await settled(engine);
  assert.equal(calls, 1); assert.equal(view(engine, bot.id).trimming, false); assert.equal(bot.transcript, undefined); assert.equal(engine.isBusy(bot.id), false); assert.deepEqual(reports, []);
  assert.ok(host.session.sessionManager.getBranch().every(entry => entry.type !== 'compaction'));
  await engine.run(bot.id, 'Cooldown reply'); await settled(engine); assert.equal(calls, 1);
  engine.compactionRetryAt.set(bot.id, 0);
  engine.summarizeSnapshot = async () => { calls++; return { summary: 'Recovered summary', firstKeptEntryId: kept, tokensBefore: BACKGROUND_COMPACTION_TOKENS }; };
  await engine.run(bot.id, 'Retry reply'); await settled(engine); assert.equal(calls, 2); assert.ok(bot.transcript); assert.deepEqual(reports, []);
}));

test('Stop cancels the foreground reply but not independent trimming', () => fixture(async ({ engine, bot, host, kept }) => {
  const control = summaryControl(engine, kept), turnGate = deferred();
  try {
    foreground(host); await engine.run(bot.id, 'Threshold');
    foreground(host, BACKGROUND_COMPACTION_TOKENS + 10, turnGate); const running = engine.run(bot.id, 'Stopped foreground'); const failure = assert.rejects(running, /cancel|stopped/i);
    await until(() => engine.activeRuns.has(bot.id)); engine.stop(bot.id);
    assert.equal(control.calls[0].signal.aborted, false);
    control.gate.resolve(); await until(() => !engine.compactionJobs.size); assert.equal(bot.transcript, undefined);
    turnGate.resolve(); await failure; await settled(engine);
    assert.ok(bot.transcript); assert.ok(host.session.messages.some(message => message.role === 'user' && message.content === 'Stopped foreground'));
  } finally { control.gate.resolve(); turnGate.resolve(); }
}));

for (const operation of ['delete', 'shutdownForUpdate', 'shutdownForRestore', 'dispose']) {
  test(`${operation} cancels background work and prevents stale writes`, () => fixture(async ({ engine, bot, host }) => {
    let signal;
    engine.summarizeSnapshot = async (_source, _entries, _loader, abort) => { signal = abort; await new Promise((_, reject) => abort.addEventListener('abort', () => reject(new Error('Cancelled')), { once: true })); };
    foreground(host); await engine.run(bot.id, 'Threshold'); assert.ok(signal);
    if (operation === 'delete') await engine.prepareBotDeletion(bot.id); else await engine[operation]();
    await settled(engine); assert.equal(signal.aborted, true); assert.equal(engine.backgroundCompactions.size, 0); assert.equal(bot.transcript, undefined);
  }));
}

test('Chief and ordinary bots summarize independently; one bot never blocks another', () => fixture(async ({ engine, store, bot, host, kept }) => {
  const other = createBot('Other bot', '#8ac76c'); other.modelKey = bot.modelKey; configureMemoryLearning(other, false); store.data.bots.push(other); await store.save();
  const otherHost = await engine.getHost(other.id), control = summaryControl(engine, kept);
  try {
    foreground(host); await engine.run(bot.id, 'Chief threshold');
    foreground(otherHost, 100); assert.equal(await engine.run(other.id, 'Independent reply'), 'Reply to Independent reply');
    assert.equal(control.calls.length, 1); assert.equal(view(engine, other.id).trimming, false); assert.equal(engine.isBusy(other.id), false);
  } finally { control.gate.resolve(); await settled(engine); }
}));
