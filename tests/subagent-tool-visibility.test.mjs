import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const electron = new URL('./fixtures/electron-stub.mjs', import.meta.url).href;
registerHooks({ resolve(s, c, next) { return s === 'electron' ? { url: electron, shortCircuit: true } : next(s, c); } });
const { Engine } = await import('../dist/main/agents/engine.js');
const { Store, closeStores } = await import('./profile-fixture.mjs');
const { ModelRuntime } = await import('@earendil-works/pi-coding-agent');
const { InMemoryCredentialStore } = await import('@earendil-works/pi-ai');

for (const [provider, modelId] of [['openai','gpt-4o-mini'],['openai-codex','gpt-6-luna']]) for (const legacy of [false, true]) test(`${provider} provider request advertises Explore/Work and configuration without workspace${legacy ? ' after reopening legacy history' : ''}`, async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'pikins-tool-wire-')), store = new Store(root), engine = new Engine(store, {}, root, path.join(root, 'docfoo'));
  try {
    const credentials = new InMemoryCredentialStore();
    const token = provider === 'openai-codex' ? `offline.${Buffer.from(JSON.stringify({'https://api.openai.com/auth':{chatgpt_account_id:'offline-account'}})).toString('base64')}.fixture` : 'offline-wire-only';
    if(provider==='openai-codex')await credentials.modify(provider,async()=>({type:'oauth',access:token,refresh:'offline-refresh',expires:Date.now()+3600000}));
    const runtime = await ModelRuntime.create({ credentials, modelsPath: path.join(root, 'pi', 'models.json') });
    if(provider==='openai')await runtime.setRuntimeApiKey(provider, token);
    const model = runtime.getModel(provider, modelId); assert.ok(model);
    engine.modelRuntime = runtime; engine.available = [model];
    const bot = store.data.bots[0]; bot.modelKey = `${provider}/${modelId}`; await store.save();
    let host = await engine.getHost(bot.id);
    if (legacy) {
      host.session.sessionManager.appendMessage({ role: 'system', content: 'Legacy conversation without workspace helpers', toolsAdded: [], timestamp: 1 });
      host.session.sessionManager.appendMessage({ role: 'user', content: 'Dummy old request', timestamp: 2 });
      await engine.retireHost(bot.id, host); host = await engine.getHost(bot.id);
    }
    async function request() {
      host.session.setAutoRetryEnabled(false); host.session.setAutoCompactionEnabled(false);
      const original = host.session.agent.streamFunction; let body;
      host.session.agent.streamFunction = (selected, context, options) => runtime.streamSimple(selected, context, { ...options, apiKey: token, transport: 'sse', maxRetries: 0, fetch: async () => { throw new Error('HTTP is forbidden in this fixture'); }, onPayload(value) { body = value; throw new Error('OFFLINE_REQUEST_CAPTURED'); } });
      try { await host.session.prompt('Which subagents do you have?'); } finally { host.session.agent.streamFunction = original; }
      assert.ok(body, 'Real provider serializer must run without making an HTTP request');
      const declarations=[...body.tools??[],...(body.input??[]).flatMap(item=>item.tools??[])];
      const tools=declarations.flatMap(t=>t.type==='namespace'?t.tools??[]:[t]).map(t=>t.function??t);
      const delegate = tools.find(t => t.name === 'subagent');
      assert.ok(delegate, 'subagent must reach the provider, not just agent.state.tools');
      assert.deepEqual(delegate.parameters.properties.agent.anyOf.map(t => t.const).sort(), ['explore', 'work']);
      assert.ok(tools.some(t => t.name === 'configure_subagents'));
      if(bot.workspace)for(const name of ['workspace_info','read_file','list_files','search_files','find_files'])assert.ok(tools.some(t=>t.name===name),`${name} must reach the provider after workspace selection`);
      assert.match(JSON.stringify([body.instructions,body.messages??body.input]), /Explore.*Work|explore.*work/s);
    }
    await request();
    await store.updateBot(bot.id, b => { b.workspace = root; }); engine.resetBot(bot.id); host = await engine.getHost(bot.id); await request();
    await store.updateBot(bot.id, b => { b.workspace = null; }); engine.resetBot(bot.id); host = await engine.getHost(bot.id); await request();
  } finally { await engine.shutdownForUpdate(); await closeStores(root); rmSync(root, { recursive: true, force: true }); }
});
