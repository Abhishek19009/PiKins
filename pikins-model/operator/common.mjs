import { cleanMetadata } from '../metadata.mjs';

export function makeRedactor(env = process.env, extra = []) {
  const secrets = [...extra, ...Object.entries(env).filter(([name]) => /key|token|secret|password|credential/i.test(name)).map(([, value]) => value)]
    .filter(value => typeof value === 'string' && value.length >= 4).sort((a, b) => b.length - a.length);
  return value => {
    let text = String(value ?? '').replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '');
    for (const secret of secrets) text = text.replaceAll(secret, '[redacted]');
    return text.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[redacted]').replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, '$1[redacted]@').slice(-16_384);
  };
}

export function configString(config, key) {
  const raw = config.match(new RegExp(`^${key}\\s*=\\s*(.+)$`, 'm'))?.[1]?.trim();
  if (!raw) throw new Error(`Missing ${key} in wrangler.toml.`);
  if (raw.startsWith("'") && raw.endsWith("'")) return raw.slice(1, -1);
  const value = JSON.parse(raw);
  if (typeof value !== 'string') throw new Error(`Invalid ${key} in wrangler.toml.`);
  return value;
}

export function workerMetadata(model) {
  const metadata = cleanMetadata({ context_window: model.contextWindow, max_tokens: model.maxTokens, reasoning: model.reasoning, input: model.input, thinking_level_map: model.thinkingLevelMap, compat: model.compat });
  if (!metadata) throw new Error('The selected model has invalid capability metadata.');
  return metadata;
}

export function publicEndpoint(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || /[{}]/.test(value)) throw new Error('This provider needs endpoint preparation that the OpenAI-compatible gateway cannot perform.');
  return url.href.replace(/\/+$/, '');
}

const forbidden = /^(authorization|proxy-authorization|host|content-type|content-length|connection|transfer-encoding|cookie|set-cookie)$/i;
export function connectionFor(model, result) {
  if (!result?.auth?.apiKey?.trim()) throw new Error('No API key is available for this provider. Set its environment variables and restart the panel.');
  const key = result.auth.apiKey.trim();
  if (/[\r\n]/.test(key)) throw new Error('The provider API key contains invalid line breaks.');
  const headers = {};
  for (const [name, value] of Object.entries({ ...model.headers, ...result.auth.headers })) {
    if (forbidden.test(name) || value === undefined || value === null) continue;
    if (!/^[a-zA-Z0-9!#$%&'*+.^_`|~-]+$/.test(name) || typeof value !== 'string' || /[\r\n]/.test(value)) throw new Error('The provider has an unsupported upstream header.');
    headers[name] = value;
  }
  const configured = { ...model, baseUrl: publicEndpoint(result.auth.baseUrl || model.baseUrl) };
  workerMetadata(configured);
  return { model: configured, key, headers };
}

export function modelView(model, providerName) {
  const input = model.cost?.input, output = model.cost?.output;
  const priced = model.provider !== 'inferx' && Number.isFinite(input) && Number.isFinite(output) && input >= 0 && output >= 0 && input + output > 0;
  return {
    key: `${model.provider}/${model.id}`, id: model.id, name: model.name, provider: model.provider, providerName,
    contextWindow: model.contextWindow, maxTokens: model.maxTokens, input: [...model.input], reasoning: model.reasoning,
    pricing: priced ? { input, output, cacheRead: model.cost.cacheRead ?? 0 } : null,
  };
}
