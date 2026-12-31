import type { BrowserWindow } from 'electron';
import type { AppView } from '../../shared/contracts/ipc.js';
import type { Engine } from '../agents/engine.js';
import type { Store } from '../storage/store.js';
import { inceptionProvider } from '../providers/inception.js';

export async function inceptionUiSmoke(engine: Engine, store: Store, win: BrowserWindow, hooks: { action: (name: string, payload?: unknown) => Promise<unknown>; publish: (view: AppView) => void; shot: (name: string) => Promise<void> }) {
  const runtime = engine.getRuntime()!, original = runtime.getRegisteredNativeProvider('inception');
  if (!original) throw new Error('Inception was not registered by Engine.init.');
  const previousKey = process.env.INCEPTION_API_KEY, previousBot = store.data.activeBotId, previousSelection = store.data.lastBotSelection;
  const refresh = engine.refreshModels.bind(engine), key = 'offline-inception-ui-key', modelKey = 'inception/mercury-2.5';
  let calls = 0, fail = false, botId: string | undefined;
  const js = <T>(code: string): Promise<T> => win.webContents.executeJavaScript(code);
  const delay = () => new Promise(resolve => setTimeout(resolve, 100));
  const wait = async (name: string, code: string) => { for (let i = 0; i < 80; i++) { if (await js(code)) return; await delay(); } throw new Error(`Inception UI timeout: ${name}`); };
  const check = async (name: string, code: string) => { if (!await js(code)) throw new Error(`Inception UI check failed: ${name}`); };
  const close = () => js("document.querySelector('#modal:not(.hidden) .dialog-header button')?.click();true");
  const publish = async () => { hooks.publish(engine.snapshot()); await delay(); };
  try {
    await close(); process.env.INCEPTION_API_KEY = key;
    runtime.registerNativeProvider(inceptionProvider({ fetch: async (url, init) => {
      if (url !== 'https://api.inceptionlabs.ai/v1/chat/completions/models' || new Headers(init?.headers).get('authorization') !== `Bearer ${key}` || init?.redirect !== 'error') throw new Error('Incorrect Inception discovery request.');
      calls++;
      if (fail) return new Response(key, { status: 503 });
      return new Response(JSON.stringify({ data: [
        { id: 'mercury-2.5', name: 'Mercury 2.5', context_length: 260000, max_output_length: 65536 },
        ...(calls > 1 ? [{ id: 'mercury-2', name: 'Mercury 2', context_length: 128000, max_output_length: 50000 }] : []),
      ] }), { headers: { 'content-type': 'application/json' } });
    } }));
    engine.refreshModels = (force = false, allowNetwork = true, providers) => {
      const online = force && allowNetwork && (!providers || providers.includes('inception'));
      return refresh(force, online, online ? ['inception'] : providers);
    };
    await refresh(false, false); await refresh(false, false);
    const provider = (await hooks.action('auth:providers') as Array<{ id: string; configured: boolean; label?: string }>).find(p => p.id === 'inception');
    if (!provider?.configured || provider.label !== 'INCEPTION_API_KEY' || calls !== 0) throw new Error('Inception environment auth did not work during offline startup.');
    const bot = await store.addBot('Inception UI fixture', '#59c3b0', '', { modelKey, thinking: 'off' }); botId = bot.id;
    await hooks.action('activate', { botId }); await publish();
    await js("document.getElementById('settings').click();document.getElementById('providers-tab').click();true");
    await wait('provider connected with local logo', "(()=>{const row=document.querySelector('.provider-row[data-provider-id=inception]'),img=row?.querySelector('.provider-logo img');return row?.querySelector('.provider-connected')?.textContent==='Connected'&&img?.getAttribute('src')==='./assets/providers/inception.svg'&&img.complete&&img.naturalWidth>0})()");
    await js("(()=>{const search=document.getElementById('providers-search');search.value='inception';search.dispatchEvent(new Event('input'));return true})()");
    await check('provider search', "[...document.querySelectorAll('.provider-row')].filter(row=>!row.classList.contains('panel-search-hidden')).map(row=>row.dataset.providerId).join(',')==='inception'");
    await delay(); await hooks.shot(`inception-${store.data.appearance.theme}-provider`);
    await js("document.getElementById('settings-tab').click();document.querySelector('.custom-overrides .model-refresh').click();true");
    await wait('General refresh discovers Inception', "document.getElementById('toast').textContent==='Model catalogue refreshed.'&&!document.querySelector('.custom-overrides .model-refresh').disabled");
    if (Number(calls) !== 1) throw new Error(`General refresh expected one Inception catalogue request, received ${calls} (${store.data.appearance.theme}).`);
    await close(); await publish();
    await js("(()=>{if(document.getElementById('response-options').classList.contains('hidden'))document.getElementById('more-options').click();document.querySelector('#model-picker summary').click();const search=document.querySelector('.model-popup .model-search');search.value='inception';search.dispatchEvent(new Event('input'));return true})()");
    await check('model and supported thinking levels are visible', "document.getElementById('model').value==='inception/mercury-2.5'&&!!document.querySelector('.model-choice[data-value=\"inception/mercury-2.5\"]')&&[...document.getElementById('thinking').options].map(option=>option.value).join(',')===',off,low,medium,high'");
    await js("document.querySelector('.model-popup .model-refresh').click();true");
    await wait('picker refresh bypasses TTL and adds Mercury 2', "!!document.querySelector('.model-choice[data-value=\"inception/mercury-2\"]')&&!document.querySelector('.model-popup .model-refresh').disabled");
    if (Number(calls) !== 2) throw new Error(`Picker refresh expected two Inception catalogue requests, received ${calls} (${store.data.appearance.theme}).`);
    await check('refresh preserves selection and search', "document.getElementById('model').value==='inception/mercury-2.5'&&document.querySelector('.model-popup .model-search').value==='inception'");
    await delay(); await hooks.shot(`inception-${store.data.appearance.theme}-models`);
    fail = true; await js("document.querySelector('.model-popup .model-refresh').click();true");
    await wait('failed refresh is safely reported', "document.getElementById('toast').textContent.includes('Inception catalogue returned HTTP 503')&&!document.querySelector('.model-popup .model-refresh').disabled");
    await check('failed refresh retains models and never reveals the key', `document.getElementById('model').value==='${modelKey}'&&!!document.querySelector('.model-choice[data-value="inception/mercury-2"]')&&!document.body.textContent.includes('${key}')`);
    return { inceptionEnvironment: true, inceptionProviderUI: true, inceptionRefresh: true };
  } finally {
    engine.refreshModels = refresh;
    await js("document.querySelector('.model-popup .model-search')?.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));if(!document.getElementById('response-options').classList.contains('hidden'))document.getElementById('more-options').click();true");
    await close();
    if (previousKey === undefined) delete process.env.INCEPTION_API_KEY; else process.env.INCEPTION_API_KEY = previousKey;
    runtime.registerNativeProvider(original);
    if (botId) { await engine.prepareBotDeletion(botId); engine.forgetBot(botId); store.data.bots = store.data.bots.filter(bot => bot.id !== botId); }
    store.data.lastBotSelection = previousSelection; await store.save();
    await refresh(false, false); await hooks.action('activate', { botId: previousBot }); await publish();
  }
}
