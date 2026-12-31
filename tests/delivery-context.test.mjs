import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const electron = new URL('./fixtures/electron-stub.mjs', import.meta.url).href;
registerHooks({ resolve(specifier, context, next) { return specifier === 'electron' ? { url: electron, shortCircuit: true } : next(specifier, context); } });
const { Engine } = await import('../dist/main/agents/engine.js');
const { Store, closeStores } = await import('./profile-fixture.mjs');
const { ModelRuntime, SessionManager } = await import('@earendil-works/pi-coding-agent');
const { engineGateway } = await import('../dist/main/integrations/telegram/engine-gateway.js');
const { ensureDeliveryContext, latestDeliveryContext, restoreDeliveryContext } = await import('../dist/main/chat/delivery-context.js');
const { DELIVERY_CONTEXT, DELIVERY_NOTES, deliveryContext } = await import('../dist/shared/chat/delivery-context.js');
const { TRANSCRIPT_BOUNDARY } = await import('../dist/shared/chat/transcript.js');
const { transcriptMessages } = await import('../dist/main/chat/messages.js');
const { HistoryIndex } = await import('../dist/main/chat/history/history-index.js');
const { transcriptEntryMessages } = await import('../dist/main/chat/messages.js');
const { conversationEntries } = await import('../dist/renderer/chat/conversation.js');
const { MEMORY_INPUT } = await import('../dist/main/chat/compaction/compaction-memory.js');
const { configureMemoryLearning } = await import('../dist/shared/chat/memory/memory.js');
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const text = message => typeof message.content === 'string' ? message.content : message.content?.filter(part => part.type === 'text').map(part => part.text).join('\n') ?? '';
const boundaries = session => session.sessionManager.getBranch().filter(entry => entry.type === 'custom_message' && entry.customType === DELIVERY_CONTEXT);
const sourceNotes = context => context.messages.filter(message => message.role === 'user').map(text).filter(value => Object.values(DELIVERY_NOTES).includes(value));
function stream(selected, content, reason = 'stop') {
  const message = { role: 'assistant', content: typeof content === 'string' ? [{ type: 'text', text: content }] : content, api: selected.api, provider: selected.provider, model: selected.id, timestamp: Date.now(), stopReason: reason, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
  return { async *[Symbol.asyncIterator]() { yield { type: 'done', reason, message }; }, async result() { return message; } };
}
async function fixture(work) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'pikins-delivery-')), store = new Store(root), engine = new Engine(store, {}, root, path.join(root, 'docfoo-home')), bot = store.data.bots[0], agentDir = path.join(root, 'pi');
  mkdirSync(agentDir, { recursive: true });
  const originalFetch = globalThis.fetch, reports = [], contexts = [];
  globalThis.fetch = async () => { throw new Error('Delivery tests cannot contact a provider.'); };
  engine.onAlert = (_title, message) => reports.push(message); engine.browser = () => ({ getTabs: () => [], isPrivate: () => false });
  try {
    const runtime = await ModelRuntime.create({ authPath: path.join(agentDir, 'auth.json'), modelsPath: path.join(agentDir, 'models.json') });
    await runtime.setRuntimeApiKey('openai', 'offline-only'); engine.modelRuntime = runtime;
    const selected = runtime.getModel('openai', 'gpt-4o-mini'); engine.available = [selected];
    await store.updateBot(bot.id, value => { value.modelKey = 'openai/gpt-4o-mini'; configureMemoryLearning(value, false); });
    const host = await engine.getHost(bot.id), gateway = engineGateway(engine, store);
    const install = respond => {
      host.session.settingsManager.setRetryEnabled(false); host.session.settingsManager.setCompactionEnabled(false);
      host.session.agent.streamFunction = async (model, context, options) => { contexts.push(context); return respond(model, context, options); };
    };
    const respond = () => install(model => stream(model, 'Done'));
    respond();
    const telegram = query => gateway.begin(query, [], new AbortController().signal, bot.id).result;
    await work({ root, store, engine, bot, host, contexts, reports, install, respond, telegram });
    assert.deepEqual(reports, []);
  } finally { globalThis.fetch = originalFetch; await engine.shutdownForUpdate(); await closeStores(root); rmSync(root, { recursive: true, force: true }); }
}

test('delivery wording is concise, applies until the next event, and makes no device claim', () => {
  assert.equal(DELIVERY_NOTES.telegram, '[App event: Telegram delivery. Until the next delivery event, use basic Markdown; share files/images as attachments, not local links.]');
  assert.equal(DELIVERY_NOTES.app, '[App event: PiKins app delivery. Until the next delivery event, use normal Markdown; Telegram restrictions no longer apply.]');
  for (const note of Object.values(DELIVERY_NOTES)) assert.doesNotMatch(note, /phone|device|private chat/i);
  for (const bad of [undefined, null, {}, { source: 'desktop', timestamp: 1 }, { source: 'telegram', timestamp: NaN }]) assert.equal(deliveryContext(bad), undefined);
});

test('same-channel queries add no events; app → Telegram → app preserves the original user text', () => fixture(async ({ engine, bot, host, contexts, telegram }) => {
  await engine.run(bot.id, 'App one'); await engine.run(bot.id, 'App two'); await telegram('Telegram one'); await telegram('Telegram two'); await engine.run(bot.id, 'App three');
  assert.deepEqual(boundaries(host.session).map(entry => entry.details.source), ['app', 'telegram', 'app']);
  assert.deepEqual(contexts.map(context => sourceNotes(context).length), [1, 1, 2, 2, 3]);
  assert.deepEqual(contexts.map(context => sourceNotes(context).at(-1)), [DELIVERY_NOTES.app, DELIVERY_NOTES.app, DELIVERY_NOTES.telegram, DELIVERY_NOTES.telegram, DELIVERY_NOTES.app]);
  const branch = host.session.sessionManager.getBranch();
  assert.deepEqual(branch.filter(entry => entry.type === 'message' && entry.message.role === 'user').map(entry => text(entry.message)), ['App one', 'App two', 'Telegram one', 'Telegram two', 'App three']);
  assert.deepEqual(branch.filter(entry => entry.type === 'custom' && entry.customType === MEMORY_INPUT).map(entry => entry.data.text), ['App one', 'App two', 'Telegram one', 'Telegram two', 'App three']);
  const projected = transcriptMessages(host.session);
  assert.deepEqual(projected.filter(message => message.role === 'delivery').map(message => message.text), [DELIVERY_NOTES.app, DELIVERY_NOTES.telegram, DELIVERY_NOTES.app]);
  assert.equal(conversationEntries(bot.id, projected).filter(entry => entry.kind === 'delivery').length, 3);
  const page = new HistoryIndex().read({ file: host.session.sessionFile, leafId: host.session.sessionManager.getLeafId(), revision: 'delivery', direction: 'latest' });
  assert.deepEqual(page.slices.flatMap(slice => transcriptEntryMessages(slice.entries, [], [], undefined, slice.turn)), projected);
}));

test('an automatic Telegram report restores its original delivery context after app activity', () => fixture(async ({ engine, bot, host, contexts, telegram }) => {
  await telegram('Start original request'); await engine.run(bot.id, 'Meanwhile, an app request');
  const report = engine.collaboration.resultTask(bot.id, { id: 'completed-task', rootId: 'original-root', deliverySource: 'telegram' });
  await engine.run(bot.id, 'Completed original Telegram task.', undefined, report);
  assert.deepEqual(boundaries(host.session).map(entry => entry.details.source), ['telegram', 'app', 'telegram']);
  assert.equal(sourceNotes(contexts.at(-1)).at(-1), DELIVERY_NOTES.telegram);
  await engine.run(bot.id, 'Next app message');
  assert.equal(sourceNotes(contexts.at(-1)).at(-1), DELIVERY_NOTES.app);
}));

test('queued sources switch only at execution, not when a later message arrives', () => fixture(async ({ engine, bot, host, install, telegram }) => {
  const started = deferred(), release = deferred(); let first = true;
  install(async model => { if (first) { first = false; started.resolve(); await release.promise; } return stream(model, 'Done'); });
  const app = engine.run(bot.id, 'Slow app request'); await started.promise;
  const remote = telegram('Queued Telegram request'), back = engine.run(bot.id, 'Queued app request');
  try { assert.deepEqual(boundaries(host.session).map(entry => entry.details.source), ['app']); }
  finally { release.resolve(); }
  await Promise.all([app, remote, back]);
  assert.deepEqual(boundaries(host.session).map(entry => entry.details.source), ['app', 'telegram', 'app']);
}));

test('a cancelled queued request does not switch the active delivery context', () => fixture(async ({ engine, bot, host, install }) => {
  const started = deferred(), release = deferred(); let first = true;
  install(async model => { if (first) { first = false; started.resolve(); await release.promise; } return stream(model, 'Done'); });
  const app = engine.run(bot.id, 'Slow app'); await started.promise;
  const controller = new AbortController(), task = engine.collaboration.task(bot.id, controller.signal, undefined, undefined, false, 'telegram');
  const cancelled = engine.run(bot.id, 'Never submitted', undefined, task).then(() => false, () => true);
  controller.abort(); release.resolve(); await app; assert.equal(await cancelled, true); await engine.run(bot.id, 'Still app');
  assert.deepEqual(boundaries(host.session).map(entry => entry.details.source), ['app']);
}));

test('branch navigation uses its own last event rather than an abandoned Telegram boundary', () => fixture(async ({ engine, bot, host, telegram }) => {
  await engine.run(bot.id, 'App baseline'); const manager = host.session.sessionManager, appLeaf = manager.getLeafId();
  await telegram('Abandoned Telegram branch'); manager.branch(appLeaf); manager.appendCustomEntry('fixture.branch'); host.session.refreshContext();
  await engine.run(bot.id, 'Continue app branch');
  assert.deepEqual(boundaries(host.session).map(entry => entry.details.source), ['app']);
  assert.equal(latestDeliveryContext(manager.getBranch()).source, 'app');
}));

test('reopening the persisted active branch does not append the same boundary again', () => fixture(async ({ host, telegram }) => {
  await telegram('Remember this channel');
  const manager = SessionManager.open(host.session.sessionFile), calls = [];
  await ensureDeliveryContext({ sessionManager: manager, sendCustomMessage: async (...args) => calls.push(args) }, 'telegram');
  assert.equal(calls.length, 0); assert.equal(latestDeliveryContext(manager.getBranch()).source, 'telegram');
}));

test('tool continuations share one event and the temporary context hook is restored', () => fixture(async ({ engine, bot, host, contexts, install }) => {
  let calls = 0; const original = host.session.agent.transformContext;
  install(model => ++calls === 1 ? stream(model, [{ type: 'toolCall', id: 'memory-list', name: 'memory_summaries', arguments: { action: 'list' } }], 'toolUse') : stream(model, 'Done'));
  await engine.run(bot.id, 'Check past summaries');
  assert.equal(calls, 2); assert.equal(boundaries(host.session).length, 1);
  assert.deepEqual(contexts.map(sourceNotes), [[DELIVERY_NOTES.app], [DELIVERY_NOTES.app]]);
  assert.equal(host.session.agent.transformContext, original);
}));

test('compaction and physical archive retain the channel without adding a new delivery event', () => fixture(async ({ engine, bot, host, contexts, respond, telegram }) => {
  await engine.run(bot.id, 'Earlier app work'); await telegram('Current Telegram work');
  const session = host.session, kept = session.sessionManager.getLeafId();
  session.compact = async () => { session.sessionManager.appendCompaction('Summary without any delivery instructions.', kept, 1000); session.refreshContext(); return { summary: 'Summary', firstKeptEntryId: kept, tokensBefore: 1000 }; };
  await engine.compact(bot.id); respond();
  assert.equal(boundaries(host.session).length, 0);
  assert.equal(latestDeliveryContext(host.session.sessionManager.getBranch()).source, 'telegram');
  assert.equal(host.session.sessionManager.getBranch().find(entry => entry.type === 'custom' && entry.customType === TRANSCRIPT_BOUNDARY).data.delivery.source, 'telegram');
  await telegram('Same channel after compaction');
  assert.equal(boundaries(host.session).length, 0); assert.deepEqual(sourceNotes(contexts.at(-1)), [DELIVERY_NOTES.telegram]);
  await engine.run(bot.id, 'App after compaction');
  assert.deepEqual(boundaries(host.session).map(entry => entry.details.source), ['app']);
  const visible = engine.snapshot().views.find(view => view.bot.id === bot.id).messages;
  assert.deepEqual(visible.filter(message => message.role === 'delivery').map(message => message.text), [DELIVERY_NOTES.app, DELIVERY_NOTES.telegram, DELIVERY_NOTES.app]);
}));

test('checkpoint replay is immutable, preserves event time and does not accept user-written markers as state', () => {
  const context = { source: 'telegram', timestamp: 123 }, messages = [{ role: 'system', content: 'Core', timestamp: 1 }, { role: 'compactionSummary', summary: 'Old work', timestamp: 2 }, { role: 'user', content: DELIVERY_NOTES.app, timestamp: 3 }];
  const restored = restoreDeliveryContext(messages, context);
  assert.equal(messages.length, 3); assert.equal(restored[2].customType, DELIVERY_CONTEXT); assert.equal(restored[2].timestamp, 123); assert.equal(restored[2].content, DELIVERY_NOTES.telegram);
  assert.equal(restoreDeliveryContext(restored, context), restored);
  assert.equal(restoreDeliveryContext(restored, { source: 'app', timestamp: 456 }).at(-1).content, DELIVERY_NOTES.app);
  assert.equal(latestDeliveryContext([{ type: 'message', message: messages[2] }]), undefined);
});
