import { createProvider } from '@earendil-works/pi-ai';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import { PROVIDER_ID, PROVIDER_NAME, MODEL_ID, MODEL_NAME, PUBLIC_KEY, BASE_URL } from './identity.mjs';
import { cleanMetadata, FALLBACK_METADATA, record } from './metadata.mjs';

const TTL_MS = 5 * 60_000;

function endpoint(value) {
  const url = new URL(value);
  if (url.username || url.password || url.search || url.hash || !(url.protocol === 'https:' || url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) throw new Error('PiKins model URL must be HTTPS (or loopback HTTP for development).');
  return url.href.replace(/\/+$/, '');
}

async function boundedJson(response) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Empty model catalogue.');
  let length = 0;
  const chunks = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > 1_048_576) throw new Error('Model catalogue too large.');
      chunks.push(value);
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return JSON.parse(new TextDecoder().decode(bytes));
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}

export function pikinsProvider(dependencies = {}) {
  const request = dependencies.fetch ?? fetch, now = dependencies.now ?? Date.now;
  const baseUrl = endpoint(dependencies.baseUrl ?? process.env.PIKINS_MODEL_URL ?? BASE_URL);
  const toModel = metadata => ({
    provider: PROVIDER_ID, id: MODEL_ID, name: MODEL_NAME, api: 'openai-completions', baseUrl,
    reasoning: metadata.reasoning, input: metadata.input, thinkingLevelMap: metadata.thinking_level_map,
    contextWindow: metadata.context_window, maxTokens: metadata.max_tokens, compat: metadata.compat,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  });
  let models = [toModel(FALLBACK_METADATA)];
  const api = openAICompletionsApi();
  const withSession = options => {
    if (new URL(baseUrl).hostname.endsWith('.invalid')) throw new Error('Cosmic Pikins (free) has not been deployed yet. Configure its public Worker URL before release, or select another connected provider.');
    return { ...options, headers: { ...options?.headers, ...(options?.sessionId ? { 'x-pikins-session': options.sessionId } : {}) } };
  };
  const transport = createProvider({
    id: PROVIDER_ID, name: PROVIDER_NAME, baseUrl, models: [],
    auth: { apiKey: { name: 'Free — no sign-in required',
      check: async () => ({ type: 'api_key', source: 'Included with PiKins' }),
      resolve: async () => ({ auth: { apiKey: PUBLIC_KEY }, source: 'Included with PiKins' }),
    } },
    api: {
      stream: (model, context, options) => api.stream(model, context, withSession(options)),
      streamSimple: (model, context, options) => api.streamSimple(model, context, withSession(options)),
    },
  });
  return {
    ...transport, getModels: () => models, getAllModels: () => models,
    async refreshModels(context) {
      const stored = context.stored;
      const cached = stored?.models?.find(row => row.provider === PROVIDER_ID && row.id === MODEL_ID && row.api === 'openai-completions' && row.baseUrl === baseUrl);
      const restored = cached && cleanMetadata({ context_window: cached.contextWindow, max_tokens: cached.maxTokens, reasoning: cached.reasoning, input: cached.input, thinking_level_map: cached.thinkingLevelMap, compat: cached.compat });
      if (restored && !await context.publish({ update: () => { models = [toModel(restored)]; } })) return;
      const age = now() - (stored?.checkedAt ?? 0);
      if (!context.allowNetwork || context.signal.aborted || !context.force && restored && age >= 0 && age < TTL_MS) return;
      if (new URL(baseUrl).hostname.endsWith('.invalid')) return;
      try {
        const response = await request(`${baseUrl}/models`, { signal: AbortSignal.any([context.signal, AbortSignal.timeout(10_000)]), redirect: 'error' });
        if (!response.ok) { await response.body?.cancel(); throw new Error(); }
        const payload = record(await boundedJson(response));
        const row = Array.isArray(payload?.data) ? payload.data.find(row => record(row)?.id === MODEL_ID) : undefined;
        const metadata = cleanMetadata(row);
        if (!metadata) throw new Error();
        context.signal.throwIfAborted();
        const checkedAt = now();
        await context.publish({ persist: { models: [toModel(metadata)], checkedAt, lastModified: checkedAt }, update: () => { models = [toModel(metadata)]; } });
      } catch {
        context.signal.throwIfAborted();
        throw new Error('Could not refresh Cosmic Pikins (free). Cached or bundled capabilities are still available.');
      }
    },
  };
}

export function registerPikinsProvider(runtime) { runtime.registerNativeProvider(pikinsProvider()); }
