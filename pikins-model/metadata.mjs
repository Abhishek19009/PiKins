import { MODEL_ID, MODEL_NAME } from './identity.mjs';

export const record = value => value !== null && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
export const positive = value => Number.isSafeInteger(value) && value > 0;
const levels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const booleans = ['supportsStore', 'supportsDeveloperRole', 'supportsReasoningEffort', 'supportsUsageInStreaming', 'supportsStrictMode', 'supportsOpenAIGrammarTools', 'supportsMidConvoSystemMessages', 'supportsMidConvoToolAdditions', 'sendSessionAffinityHeaders', 'supportsThinkingTokenBudget', 'requiresToolResultName', 'requiresAssistantAfterToolResult', 'requiresThinkingAsText', 'requiresReasoningContentOnAssistantMessages'];
const formats = ['openai', 'openrouter', 'deepseek', 'together', 'baseten', 'zai', 'qwen', 'chat-template', 'qwen-chat-template', 'string-thinking', 'ant-ling'];

export const FALLBACK_METADATA = {
  context_window: 128_000, max_tokens: 8192, reasoning: true, input: ['text'],
  thinking_level_map: {},
  compat: { supportsStore: false, supportsDeveloperRole: false, maxTokensField: 'max_tokens', thinkingFormat: 'chat-template', chatTemplateKwargs: { thinking: { $var: 'thinking.enabled' } } },
};

export function cleanMetadata(value) {
  const row = record(value);
  if (!row || !positive(row.context_window) || !positive(row.max_tokens) || row.max_tokens > row.context_window || typeof row.reasoning !== 'boolean' || !Array.isArray(row.input) || !row.input.includes('text')) return null;
  const input = row.input.includes('image') ? ['text', 'image'] : ['text'];
  const compat = { supportsStore: false, supportsDeveloperRole: false, maxTokensField: 'max_tokens' };
  const source = record(row.compat) ?? {};
  for (const key of booleans) if (typeof source[key] === 'boolean') compat[key] = source[key];
  if (['max_tokens', 'max_completion_tokens'].includes(source.maxTokensField)) compat.maxTokensField = source.maxTokensField;
  if (formats.includes(source.thinkingFormat)) compat.thinkingFormat = source.thinkingFormat;
  if (['openai', 'openai-nosession', 'openrouter'].includes(source.sessionAffinityFormat)) compat.sessionAffinityFormat = source.sessionAffinityFormat;
  if (['thinking_token_budget', 'thinking_budget', 'thinking_budget_tokens'].includes(source.thinkingTokenBudgetField)) compat.thinkingTokenBudgetField = source.thinkingTokenBudgetField;
  if (source.cacheControlFormat === 'anthropic') compat.cacheControlFormat = 'anthropic';
  for (const field of ['chatTemplateKwargs', 'chatTemplateArgs']) {
    if (!record(source[field])) continue;
    const template = Object.create(null);
    for (const [key, value] of Object.entries(source[field])) {
      if (!/^[\w.-]{1,80}$/.test(key)) continue;
      if (value === null || typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value) || typeof value === 'string' && value.length <= 256) template[key] = value;
      else if (record(value) && ['thinking.enabled', 'thinking.effort', 'thinking.budget'].includes(value.$var)) template[key] = { $var: value.$var, ...(typeof value.omitWhenOff === 'boolean' ? { omitWhenOff: value.omitWhenOff } : {}) };
    }
    compat[field] = template;
  }
  const thinking_level_map = {};
  const mapping = record(row.thinking_level_map) ?? {};
  for (const level of levels) {
    const value = mapping[level];
    if (value === null || typeof value === 'string' && /^[a-zA-Z0-9_-]{1,32}$/.test(value)) thinking_level_map[level] = value;
  }
  return { context_window: row.context_window, max_tokens: row.max_tokens, reasoning: row.reasoning, input, thinking_level_map, compat };
}

export function publicModel(metadata) {
  return { id: MODEL_ID, object: 'model', name: MODEL_NAME, ...metadata };
}
