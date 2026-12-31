import { createProvider, envApiKeyAuth, type Model, type Provider, type RefreshModelsContext } from '@earendil-works/pi-ai';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import type { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { responseText } from '../runtime/http-content.js';

export const INFERX_PROVIDER_ID = 'inferx';
export const INFERX_BASE_URL = 'https://model.inferx.net/endpoints/v1';
const CATALOGUE_TTL_MS = 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 10_000;
const positive = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const record = (value: unknown): Record<string, unknown> | undefined => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const label = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0 && value.length <= 512 && !/[\x00-\x1f\x7f]/.test(value);

type InferxModel = Model<'openai-completions'>;

function modelFromRow(value: unknown): InferxModel | null {
  const row = record(value);
  if (!row || !label(row.id)) return null;
  const id = row.id.trim();
  const reasoning = /deepseek|glm/i.test(id) && !/no[-_ ]?thinking/i.test(id);
  const contextWindow = positive(row.context_window) ? row.context_window : positive(row.max_model_len) ? row.max_model_len : 128_000;
  return {
    id, name: label(row.name) ? row.name.trim() : id,
    provider: INFERX_PROVIDER_ID, api: 'openai-completions', baseUrl: INFERX_BASE_URL,
    reasoning, input: ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow, maxTokens: Math.min(contextWindow, positive(row.max_tokens) ? row.max_tokens : 16_384),
    compat: {
      supportsDeveloperRole: false,
      maxTokensField: 'max_tokens',
      ...(reasoning ? { thinkingFormat: 'chat-template' as const, chatTemplateKwargs: { thinking: { $var: 'thinking.enabled' as const } } } : {}),
    },
  };
}

function uniqueModels(rows: readonly unknown[], restore = false): InferxModel[] {
  const seen = new Set<string>();
  return rows.flatMap(value => {
    const row = record(value);
    if (!row || restore && (row.provider !== INFERX_PROVIDER_ID || row.api !== 'openai-completions' || !positive(row.contextWindow) || !positive(row.maxTokens))) return [];
    const model = modelFromRow(restore ? { id: row.id, name: row.name, context_window: row.contextWindow, max_tokens: row.maxTokens } : row);
    if (!model || seen.has(model.id)) return [];
    seen.add(model.id); return [model];
  });
}

export function inferxProvider(dependencies: { fetch?: typeof fetch; now?: () => number } = {}): Provider<'openai-completions'> {
  const request = dependencies.fetch ?? fetch, now = dependencies.now ?? Date.now;
  let models: readonly InferxModel[] = [];
  const transport = createProvider<'openai-completions'>({
    id: INFERX_PROVIDER_ID, name: 'InferX', baseUrl: INFERX_BASE_URL,
    auth: { apiKey: envApiKeyAuth('InferX API key', ['INFERX_API_KEY']) },
    models: [], api: openAICompletionsApi(),
  });
  return {
    ...transport,
    getModels: () => models,
    getAllModels: () => models,
    async refreshModels(context: RefreshModelsContext): Promise<void> {
      const storedRows = context.stored?.models;
      const restored = Array.isArray(storedRows) ? uniqueModels(storedRows, true) : [];
      if (restored.length && !await context.publish({ update: () => { models = restored; } })) return;
      const checkedAt = context.stored?.checkedAt, age = typeof checkedAt === 'number' ? now() - checkedAt : Infinity;
      const fresh = restored.length > 0 && restored.length === storedRows?.length && Number.isFinite(age) && age >= 0 && age < CATALOGUE_TTL_MS;
      if (!context.allowNetwork || context.signal.aborted || !context.force && fresh || context.credential?.type !== 'api_key' || !context.credential.key) return;

      const signal = AbortSignal.any([context.signal, AbortSignal.timeout(FETCH_TIMEOUT_MS)]);
      let failure = 'Could not refresh InferX catalogue. Cached models are still available.';
      try {
        const response = await request(`${INFERX_BASE_URL}/models`, {
          headers: { Authorization: `Bearer ${context.credential.key}` }, signal,
          redirect: 'error',
        });
        if (!response.ok) {
          await response.body?.cancel();
          failure = response.status === 401 || response.status === 403
            ? 'InferX rejected the API key. Reconnect InferX in Settings & providers. Cached models are still available.'
            : `InferX catalogue returned HTTP ${response.status}. Cached models are still available.`;
          throw new Error(failure);
        }
        const payload = record(JSON.parse(await responseText(response, 1_048_576)));
        const discovered = Array.isArray(payload?.data) ? uniqueModels(payload.data) : [];
        if (!discovered.length) {
          failure = 'InferX returned an empty or invalid catalogue. Cached models are still available.';
          throw new Error(failure);
        }
        const checkedAt = now();
        await context.publish({
          persist: { models: discovered, checkedAt, lastModified: checkedAt },
          update: () => { models = discovered; },
        });
      } catch {
        if (context.signal.aborted) context.signal.throwIfAborted();
        throw new Error(signal.aborted ? 'InferX catalogue refresh timed out. Cached models are still available.' : failure);
      }
    },
  };
}

export function registerInferxProvider(runtime: ModelRuntime): void {
  runtime.registerNativeProvider(inferxProvider());
}
