import { createProvider, type Model, type Provider } from '@earendil-works/pi-ai';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import type { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { responseText } from '../runtime/http-content.js';

export const LLAMACPP_PROVIDER_ID = 'llamacpp';
export const LLAMACPP_BASE_URL = 'http://127.0.0.1:8080/v1';
const record = (value: unknown): Record<string, unknown> | undefined => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const positive = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const label = (value: unknown): value is string => typeof value === 'string' && !!value.trim() && value.length <= 1024 && !/[\x00-\x1f\x7f]/.test(value);
const thinkingLevels = { off: 'off', minimal: null, low: null, medium: 'medium', high: null, xhigh: null, max: null } as const;

export function llamacppProvider(dependencies: { fetch?: typeof fetch } = {}): Provider<'openai-completions'> {
  const request = dependencies.fetch ?? fetch;
  let models: readonly Model<'openai-completions'>[] = [];
  const transport = createProvider<'openai-completions'>({
    id: LLAMACPP_PROVIDER_ID, name: 'llama.cpp', baseUrl: LLAMACPP_BASE_URL,
    auth: { apiKey: {
      name: 'Local server (no key required)',
      resolve: async () => ({ auth: { apiKey: 'llama.cpp', headers: { Authorization: null } }, source: 'Local server' }),
    } },
    models: [], api: openAICompletionsApi(),
  });
  return {
    ...transport, getModels: () => models, getAllModels: () => models,
    async refreshModels(context): Promise<void> {
      if (!context.allowNetwork || context.signal.aborted) return;
      const signal = AbortSignal.any([context.signal, AbortSignal.timeout(2500)]);
      let discovered: Model<'openai-completions'>[] = [];
      try {
        const response = await request(`${LLAMACPP_BASE_URL}/models`, { signal, redirect: 'error' });
        if (!response.ok) { await response.body?.cancel(); throw new Error('Local server unavailable'); }
        const payload = record(JSON.parse(await responseText(response, 1_048_576)));
        const readProps = async (url:string):Promise<Record<string,unknown>|undefined> => {
          if(signal.aborted)return undefined;
          try {
            const response=await request(url,{signal,redirect:'error'});
            if(response.ok)return record(JSON.parse(await responseText(response,1_048_576)));
            await response.body?.cancel();
          }catch {  }
          return undefined;
        };
        let legacyProps:Promise<Record<string,unknown>|undefined>|undefined;
        const modelProps = async (id:string) => {
          const props=await readProps(`http://127.0.0.1:8080/props?model=${encodeURIComponent(id)}`);
          if(props)return props;
          legacyProps??=readProps('http://127.0.0.1:8080/props');return legacyProps;
        };
        const seen = new Set<string>();
        const loaded = (Array.isArray(payload?.data) ? payload.data : []).flatMap(value => {
          const row = record(value), meta = record(row?.meta), status = record(row?.status), architecture = record(row?.architecture);
          if (!row || !label(row.id) || row.meta === null || status?.value && status.value !== 'loaded' || seen.has(row.id)) return [];
          if (Array.isArray(architecture?.output_modalities) && !architecture.output_modalities.includes('text')) return [];
          seen.add(row.id);return [{row,id:row.id,meta,architecture}];
        });
        discovered=await Promise.all(loaded.map(async ({row,id,meta,architecture}):Promise<Model<'openai-completions'>> => {
          const props=await modelProps(id),settings=record(props?.default_generation_settings),params=record(settings?.params);
          const reasoning=typeof props?.chat_template==='string'&&/\benable_thinking\b/.test(props.chat_template);
          const contextWindow = positive(params?.n_ctx) ? params.n_ctx : positive(settings?.n_ctx) ? settings.n_ctx : positive(meta?.n_ctx_train) ? meta.n_ctx_train : 4096;
          return {
            id, name: label(row.name) ? row.name : id,
            provider: LLAMACPP_PROVIDER_ID, api: 'openai-completions', baseUrl: LLAMACPP_BASE_URL,
            reasoning, ...(reasoning?{thinkingLevelMap:{...thinkingLevels}}:{}), input: Array.isArray(architecture?.input_modalities) && architecture.input_modalities.includes('image') ? ['text', 'image'] : ['text'],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow, maxTokens: Math.min(contextWindow, 4096),
            compat: { supportsDeveloperRole: false, supportsStore: false, supportsReasoningEffort: false, supportsStrictMode: false, maxTokensField: 'max_tokens', ...(reasoning?{thinkingFormat:'qwen-chat-template' as const}:{}) },
          };
        }));
      } catch {
        if (context.signal.aborted) context.signal.throwIfAborted();
      }
      if (context.signal.aborted) context.signal.throwIfAborted();
      await context.publish({ persist: null, update: () => { models = discovered; } });
    },
  };
}

export function registerLlamacppProvider(runtime: ModelRuntime): void {
  runtime.registerNativeProvider(llamacppProvider());
}
