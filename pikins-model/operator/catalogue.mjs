import { builtinModels } from '@earendil-works/pi-ai/providers/all';
import { connectionFor, makeRedactor, modelView } from './common.mjs';

export function createCatalogue({ env = process.env, createModels = () => builtinModels({ authContext: { env: async name => env[name], fileExists: async () => false } }), loadNative = async () => {
  const [{ inferxProvider }, { inceptionProvider }] = await Promise.all([
    import('../../dist/main/providers/inferx.js'), import('../../dist/main/providers/inception.js'),
  ]);
  return [inferxProvider(), inceptionProvider()];
}, now = Date.now } = {}) {
  let models, rows = new Map(), checkedAt = 0, cache, pending;
  const redact = makeRedactor(env);
  async function refresh(force = false) {
    if (pending) return pending;
    if (!force && cache && now() - checkedAt < 300_000) return cache;
    pending = (async () => {
      const next = createModels(), warnings = [];
      let native = [];
      try { native = await loadNative(); for (const provider of native) next.setProvider(provider); }
      catch { warnings.push('Native InferX/Inception discovery is unavailable. Run npm run build at the repository root, then restart the panel.'); }
      const configured = [];
      for (const provider of next.getProviders()) {
        if (!provider.auth.apiKey) continue;
        try {
          const result = await next.getAuth(provider.id, { signal: AbortSignal.timeout(10_000) });
          if (!result?.auth.apiKey) continue;
          configured.push(provider.id);
          if (native.includes(provider)) await provider.refreshModels({
            allowNetwork: true, force, credential: { type: 'api_key', key: result.auth.apiKey },
            signal: AbortSignal.timeout(15_000), publish: async ({ update }) => { update?.(); return true; },
          });
        } catch (error) { warnings.push(redact(`${provider.name}: ${error.message}`)); }
      }
      const builtins = configured.filter(id => !native.some(provider => provider.id === id));
      if (builtins.length) {
        const result = await next.refresh({ providers: builtins, allowNetwork: true, force, signal: AbortSignal.timeout(20_000) });
        for (const [id, error] of result.errors) warnings.push(redact(`${id}: ${error.message}`));
      }
      const available = new Map(), views = [], skipped = new Set();
      for (const model of next.getModels()) {
        if (model.api !== 'openai-completions' || !configured.includes(model.provider)) continue;
        try {
          const auth = await next.getAuth(model, { signal: AbortSignal.timeout(10_000) });
          const connection = connectionFor(model, auth);
          const key = `${model.provider}/${model.id}`;
          available.set(key, connection.model);
          views.push(modelView(model, next.getProvider(model.provider).name));
        } catch (error) {
          const message = redact(`${model.provider}: ${error.message}`);
          if (!skipped.has(message)) { skipped.add(message); warnings.push(message); }
        }
      }
      views.sort((a, b) => a.providerName.localeCompare(b.providerName) || a.name.localeCompare(b.name));
      rows = available; models = next; checkedAt = now();
      return cache = { models: views, warnings, checkedAt };
    })().finally(() => { pending = undefined; });
    return pending;
  }
  return {
    refresh,
    keyFor(id, endpoint) { return [...rows].find(([, model]) => model.id === id && model.baseUrl === endpoint)?.[0] ?? null; },
    async connection(key) {
      await refresh();
      const model = rows.get(key);
      if (!model) throw new Error('That model is not in the configured compatible catalogue. Refresh the model list and select it again.');
      return connectionFor(model, await models.getAuth(model, { signal: AbortSignal.timeout(10_000) }));
    },
  };
}
