import { createProvider, envApiKeyAuth, type Model, type Provider, type RefreshModelsContext } from '@earendil-works/pi-ai';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import type { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { responseText } from '../runtime/http-content.js';

export const INCEPTION_PROVIDER_ID = 'inception';
export const INCEPTION_BASE_URL = 'https://api.inceptionlabs.ai/v1';
const CATALOGUE_TTL_MS = 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 10_000;
const record = (value: unknown): Record<string, unknown> | undefined => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const positive = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const label = (value: unknown): value is string => typeof value === 'string' && !!value.trim() && value.length <= 512 && !/[\x00-\x1f\x7f]/.test(value);
type InceptionModel = Model<'openai-completions'>;

const thinkingLevels = { off: 'instant', minimal: null, low: 'low', medium: 'medium', high: 'high', xhigh: null, max: null } as const;
function price(value: unknown, multiplier: number): number {
  if (typeof value !== 'number' && !(typeof value === 'string' && /^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(value))) return 0;
  const result = Number(value) * multiplier;
  return Number.isFinite(result) && result >= 0 ? result : 0;
}

function modelFromRow(value: unknown, restore = false): InceptionModel | null {
  const row = record(value);
  if (!row || !label(row.id) || restore && (row.provider !== INCEPTION_PROVIDER_ID || row.api !== 'openai-completions' || !positive(row.contextWindow) || !positive(row.maxTokens))) return null;
  const id = row.id.trim();
  if (row.type !== undefined && row.type !== 'chat') return null;
  if (Array.isArray(row.supported_endpoints) && !row.supported_endpoints.includes('chat.completions')) return null;
  if (/^mercury-(?:decide|edit)(?:-|$)/i.test(id)) return null;
  if (Array.isArray(row.output_modalities) && !row.output_modalities.includes('text')) return null;
  const mercury25 = id === 'mercury-2.5', mercury2 = id === 'mercury-2', voice = id === 'mercury-voice';
  const reasoning = mercury25 || mercury2 || voice;
  const context = restore ? row.contextWindow : row.context_length, output = restore ? row.maxTokens : row.max_output_length;
  const contextWindow = positive(context) ? context : mercury25 ? 260_000 : 128_000;
  const pricing = record(restore ? row.cost : row.pricing), multiplier = restore ? 1 : 1_000_000;
  const modalities = restore ? row.input : row.input_modalities;
  return {
    id, name: label(row.name) ? row.name.trim() : id,
    provider: INCEPTION_PROVIDER_ID, api: 'openai-completions', baseUrl: INCEPTION_BASE_URL,
    reasoning, ...(reasoning ? { thinkingLevelMap: { ...thinkingLevels, ...(voice ? { off: null } : {}) } } : {}),
    input: Array.isArray(modalities) && modalities.includes('image') ? ['text', 'image'] : ['text'],
    cost: {
      input: price(pricing?.[restore ? 'input' : 'prompt'], multiplier),
      output: price(pricing?.[restore ? 'output' : 'completion'], multiplier),
      cacheRead: price(pricing?.[restore ? 'cacheRead' : 'input_cache_reads'], multiplier),
      cacheWrite: price(pricing?.[restore ? 'cacheWrite' : 'input_cache_writes'], multiplier),
    },
    contextWindow, maxTokens: Math.min(contextWindow, positive(output) ? output : mercury25 ? 65_536 : mercury2 || voice ? 50_000 : 16_384),
    compat: {
      supportsDeveloperRole: false, supportsStore: false,
      supportsReasoningEffort: reasoning, thinkingFormat: 'openai',
      maxTokensField: 'max_completion_tokens', supportsUsageInStreaming: true,
      supportsLongCacheRetention: false,
    },
  };
}

function uniqueModels(rows: readonly unknown[], restore = false): InceptionModel[] {
  const seen = new Set<string>();
  return rows.flatMap(row => {
    const model = modelFromRow(row, restore);
    if (!model || seen.has(model.id)) return [];
    seen.add(model.id); return [model];
  });
}

export function inceptionProvider(dependencies: { fetch?: typeof fetch; now?: () => number } = {}): Provider<'openai-completions'> {
  const request = dependencies.fetch ?? fetch, now = dependencies.now ?? Date.now;
  let models: readonly InceptionModel[] = uniqueModels([{
    id: 'mercury-2.5', name: 'Mercury 2.5', context_length: 260_000, max_output_length: 65_536,
    pricing: { prompt: '0.00000004', completion: '0.00000015', input_cache_reads: '0.000000004' },
  }]);
  const transport = createProvider<'openai-completions'>({
    id: INCEPTION_PROVIDER_ID, name: 'Inception', baseUrl: INCEPTION_BASE_URL,
    auth: { apiKey: envApiKeyAuth('Inception API key', ['INCEPTION_API_KEY']) },
    models: [], api: openAICompletionsApi(),
  });
  return {
    ...transport, getModels: () => models, getAllModels: () => models,
    async refreshModels(context: RefreshModelsContext): Promise<void> {
      const storedRows = context.stored?.models;
      const restored = Array.isArray(storedRows) ? uniqueModels(storedRows, true) : [];
      if (restored.length && !await context.publish({ update: () => { models = restored; } })) return;
      const checkedAt = context.stored?.checkedAt, age = typeof checkedAt === 'number' ? now() - checkedAt : Infinity;
      const fresh = restored.length > 0 && restored.length === storedRows?.length && Number.isFinite(age) && age >= 0 && age < CATALOGUE_TTL_MS;
      if (!context.allowNetwork || context.signal.aborted || !context.force && fresh || context.credential?.type !== 'api_key' || !context.credential.key) return;

      const signal = AbortSignal.any([context.signal, AbortSignal.timeout(FETCH_TIMEOUT_MS)]);
      let failure = 'Could not refresh Inception catalogue. Cached or bundled models are still available.';
      try {
        const response = await request(`${INCEPTION_BASE_URL}/chat/completions/models`, {
          headers: { Authorization: `Bearer ${context.credential.key}` }, signal, redirect: 'error',
        });
        if (!response.ok) {
          await response.body?.cancel();
          failure = response.status === 401 || response.status === 403
            ? 'Inception rejected the API key. Check INCEPTION_API_KEY or reconnect Inception in Settings & providers. Cached or bundled models are still available.'
            : `Inception catalogue returned HTTP ${response.status}. Cached or bundled models are still available.`;
          throw new Error(failure);
        }
        const payload = record(JSON.parse(await responseText(response, 1_048_576)));
        const discovered = Array.isArray(payload?.data) ? uniqueModels(payload.data) : [];
        if (!discovered.length) {
          failure = 'Inception returned an empty or invalid chat catalogue. Cached or bundled models are still available.';
          throw new Error(failure);
        }
        signal.throwIfAborted();
        const checkedAt = now();
        await context.publish({
          persist: { models: discovered, checkedAt, lastModified: checkedAt },
          update: () => { models = discovered; },
        });
      } catch {
        if (context.signal.aborted) context.signal.throwIfAborted();
        throw new Error(signal.aborted ? 'Inception catalogue refresh timed out. Cached or bundled models are still available.' : failure);
      }
    },
  };
}

export function registerInceptionProvider(runtime: ModelRuntime): void {
  runtime.registerNativeProvider(inceptionProvider());
}
