import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { getBuiltinModels, getBuiltinModelDataGeneratedAt, type BuiltinProvider } from '@earendil-works/pi-ai/providers/all';
import type { ModelRuntime } from '@earendil-works/pi-coding-agent';
import type { ModelLimitOverride, ModelLimits, ModelOverrideInfo } from '../../shared/contracts/ipc.js';

type ObjectMap = Record<string, unknown>;
const object = (value: unknown): ObjectMap => value && typeof value === 'object' && !Array.isArray(value) ? value as ObjectMap : {};
const positive = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const own = (map: ObjectMap, key: string): unknown => Object.hasOwn(map, key) ? map[key] : undefined;

export class ModelOverrides {
  readonly file: string;
  constructor(private directory: string) { this.file = path.join(directory, 'models.json'); }
  private config(): ObjectMap {
    if (!existsSync(this.file)) return {};
    const value: unknown = JSON.parse(readFileSync(this.file, 'utf8').replace(/^\uFEFF/, ''));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Pi models.json must contain an object. Repair it before editing overrides.');
    return value as ObjectMap;
  }
  private entry(config: ObjectMap, provider: string, id: string): ObjectMap {
    const entry=object(own(object(config.providers),provider));return object(own(object(entry.modelOverrides),id));
  }
  keys(): Set<string> {
    const keys = new Set<string>();
    for (const [provider, value] of Object.entries(object(this.config().providers)))
      for (const [id, override] of Object.entries(object(object(value).modelOverrides))) if (Object.keys(object(override)).length) keys.add(`${provider}/${id}`);
    return keys;
  }
  list(runtime: ModelRuntime): ModelOverrideInfo[] {
    const config = this.config(); let cache: ObjectMap = {};
    try { cache = object(JSON.parse(readFileSync(path.join(this.directory, 'models-store.json'), 'utf8'))); } catch {  }
    return runtime.getAvailableSnapshot().map(model => {
      const entry = this.entry(config, model.provider, model.id), override: ModelLimitOverride = {};
      if (positive(entry.contextWindow)) override.contextWindow = entry.contextWindow;
      if (positive(entry.maxTokens)) override.maxTokens = entry.maxTokens;
      const provider = object(own(object(config.providers), model.provider)), custom = (Array.isArray(provider.models) ? provider.models : []).map(object).find(item => item.id === model.id);
      const stored = object(own(cache, model.provider)), generatedAt = getBuiltinModelDataGeneratedAt();
      const dynamic = (generatedAt === undefined || typeof stored.lastModified === 'number' && stored.lastModified > generatedAt) && Array.isArray(stored.models) ? stored.models.map(object).find(item => item.id === model.id) : undefined;
      const builtin = getBuiltinModels(model.provider as BuiltinProvider).find(item => item.id === model.id);
      const extension = runtime.getRegisteredNativeProvider(model.provider)?.getModels().find(item => item.id === model.id)
        ?? runtime.getRegisteredProviderConfig(model.provider)?.models?.find(item => item.id === model.id);
      const base = object(extension ?? custom ?? dynamic ?? builtin);
      const defaults: ModelLimits = {
        contextWindow: positive(base?.contextWindow) ? base.contextWindow : custom ? 128000 : model.contextWindow,
        maxTokens: positive(base?.maxTokens) ? base.maxTokens : custom ? 16384 : model.maxTokens,
      };
      return { key: `${model.provider}/${model.id}`, name: model.name, provider: model.provider, defaults, effective: { contextWindow: model.contextWindow, maxTokens: model.maxTokens }, override };
    });
  }
  set(runtime: ModelRuntime, key: string, value: unknown): void {
    const model = this.list(runtime).find(item => item.key === key); if (!model) throw new Error('Choose a usable model before editing its overrides.');
    if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('Model overrides must be an object.');
    if(Object.keys(value).some(key=>key!=='contextWindow'&&key!=='maxTokens'))throw new Error('Only context window and maximum output tokens can be edited here.');
    const input = object(value), contextWindow = input.contextWindow == null ? undefined : input.contextWindow, maxTokens = input.maxTokens == null ? undefined : input.maxTokens;
    if (contextWindow !== undefined && !positive(contextWindow)) throw new Error('Context window must be a positive whole number.');
    if (maxTokens !== undefined && !positive(maxTokens)) throw new Error('Maximum output tokens must be a positive whole number.');
    if ((maxTokens ?? model.defaults.maxTokens) > (contextWindow ?? model.defaults.contextWindow)) throw new Error('Maximum output tokens cannot exceed the context window.');
    const id = key.slice(model.provider.length + 1), config = this.config(), providers = object(config.providers);
    const provider = object(own(providers, model.provider)), overrides = object(provider.modelOverrides), entry = { ...this.entry(config, model.provider, id) };
    if (contextWindow === undefined) delete entry.contextWindow; else entry.contextWindow = contextWindow;
    if (maxTokens === undefined) delete entry.maxTokens; else entry.maxTokens = maxTokens;
    if (Object.keys(entry).length) Object.defineProperty(overrides, id, { value: entry, enumerable: true, configurable: true, writable: true }); else delete overrides[id];
    if (Object.keys(overrides).length) provider.modelOverrides = overrides; else delete provider.modelOverrides;
    if (Object.keys(provider).length) Object.defineProperty(providers, model.provider, { value: provider, enumerable: true, configurable: true, writable: true }); else delete providers[model.provider];
    config.providers = providers; mkdirSync(this.directory, { recursive: true }); const temporary = `${this.file}.${randomUUID()}.tmp`;
    try { writeFileSync(temporary, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600, flag: 'wx' }); renameSync(temporary, this.file); }
    finally { rmSync(temporary, { force: true }); }
  }
}
