import { createModels, getSupportedThinkingLevels } from '@earendil-works/pi-ai';
import { pikinsProvider } from '../client.mjs';
import { createWorker } from '../worker.mjs';
import { MODEL_ID } from '../identity.mjs';
import { makeRedactor } from './common.mjs';

async function boundedText(body) {
  if (!body) return '';
  const reader = body.getReader(), decoder = new TextDecoder();
  let result = '', size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read(); if (done) break;
      size += value.byteLength;
      if (size > 65_536) break;
      result += decoder.decode(value, { stream: true });
    }
    return result + decoder.decode();
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}

export async function preflight(connection, vars, { request = fetch, env = process.env } = {}) {
  const redact = makeRedactor(env, [connection.key, ...Object.values(connection.headers)]);
  let upstreamError;
  const worker = createWorker({ fetch: async (url, options) => {
    const response = await request(url, options);
    if (!response.ok && new URL(url).pathname.endsWith('/chat/completions')) {
      const text = await boundedText(response.body);
      let message = '';
      try { const data = JSON.parse(text); message = data.error?.message ?? data.message ?? ''; } catch {  }
      upstreamError = redact(`Upstream HTTP ${response.status}${message ? `: ${message}` : ''}`);
      return new Response(text, { status: response.status, headers: response.headers });
    }
    return response;
  } });
  const workerEnv = { ...vars, UPSTREAM_API_KEY: connection.key, UPSTREAM_EXTRA_HEADERS: JSON.stringify(connection.headers) };
  const local = (input, options) => worker.fetch(new Request(input, options), workerEnv);
  const models = createModels();
  models.setProvider(pikinsProvider({ baseUrl: 'https://candidate.pikins.test/v1', fetch: local }));
  const refresh = await models.refresh({ providers: ['pikins'], allowNetwork: true, force: true, signal: AbortSignal.timeout(20_000) });
  if (refresh.errors.size) throw new Error('Could not validate the candidate gateway metadata. Production has not changed.');
  const model = models.getModel('pikins', MODEL_ID), levels = getSupportedThinkingLevels(model);
  const reasoning = levels.includes('off') ? undefined : ['low', 'minimal', 'medium', 'high', 'xhigh', 'max'].find(level => levels.includes(level));
  const result = await models.completeSimple(model, { messages: [{ role: 'user', content: 'Reply with exactly OK.', timestamp: Date.now() }] }, {
    fetch: local, maxTokens: Math.min(model.maxTokens, reasoning ? 1024 : 128), reasoning, signal: AbortSignal.timeout(60_000),
  });
  if (result.stopReason !== 'stop' || !result.content.some(block => block.type === 'text' && block.text.trim())) {
    throw new Error(redact(`Live model check failed: ${upstreamError || result.errorMessage || `completion ended with ${result.stopReason}`}. Production has not changed.`));
  }
  return { inputTokens: result.usage.input, outputTokens: result.usage.output };
}
