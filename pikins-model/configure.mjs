import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { builtinModels } from '@earendil-works/pi-ai/providers/all';
import { cleanMetadata } from './metadata.mjs';

export async function resolveModel(provider, id, { env = process.env, loadInferx = () => import('../dist/main/providers/inferx.js') } = {}) {
  if (provider !== 'inferx') return builtinModels().getModel(provider, id);
  const key = env.INFERX_API_KEY?.trim();
  if (!key) throw new Error('Set INFERX_API_KEY in the environment before discovering InferX models.');
  const { inferxProvider } = await loadInferx();
  const adapter = inferxProvider();
  await adapter.refreshModels({
    allowNetwork: true, force: true, credential: { type: 'api_key', key }, signal: AbortSignal.timeout(15_000),
    publish: async ({ update }) => { update?.(); return true; },
  });
  return adapter.getModels().find(model => model.id === id);
}

export function configurationForModel(config, provider, model) {
  if (!model || model.api !== 'openai-completions') throw new Error('Choose an available Pi model with api=openai-completions. Native Responses/Anthropic/Google protocols cannot use this Worker.');
  const metadata = cleanMetadata({ context_window: model.contextWindow, max_tokens: model.maxTokens, reasoning: model.reasoning, input: model.input, thinking_level_map: model.thinkingLevelMap, compat: model.compat });
  if (!metadata) throw new Error('Unsupported model metadata. Configure and verify this endpoint manually.');
  const quote = value => JSON.stringify(value);
  for (const [key, value] of Object.entries({ UPSTREAM_BASE_URL: model.baseUrl, UPSTREAM_MODEL: model.id, UPSTREAM_SESSION_HEADER: provider === 'opencode' || provider === 'opencode-go' ? 'x-opencode-session' : '' })) {
    if (!new RegExp(`^${key} = .*$`, 'm').test(config)) throw new Error(`Missing ${key} in Worker configuration.`);
    config = config.replace(new RegExp(`^${key} = .*$`, 'm'), () => `${key} = ${quote(value)}`);
  }
  if (!/^MODEL_METADATA = .*$/m.test(config)) throw new Error('Missing MODEL_METADATA in Worker configuration.');
  return config.replace(/^MODEL_METADATA = .*$/m, () => `MODEL_METADATA = ${quote(JSON.stringify(metadata))}`);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const [provider, id] = process.argv.slice(2);
    if (!provider || !id) throw new Error('Usage: node pikins-model/configure.mjs <provider> <model-id>');
    const model = await resolveModel(provider, id);
    const file = new URL('./wrangler.toml', import.meta.url);
    const config = configurationForModel(await readFile(file, 'utf8'), provider, model);
    await writeFile(file, config);
    console.log(`Configured ${provider}/${id}. Review capabilities, provision the matching UPSTREAM_API_KEY, then deploy. Public model identity is unchanged.`);
  } catch {
    console.error('Could not configure the model. Check provider/model ID and protocol. For InferX, run npm run build and set INFERX_API_KEY before retrying.');
    process.exitCode = 1;
  }
}
