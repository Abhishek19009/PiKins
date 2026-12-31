import type { Provider } from '@earendil-works/pi-ai';
import type { ModelRuntime } from '@earendil-works/pi-coding-agent';
export function pikinsProvider(dependencies?: { fetch?: typeof fetch; now?: () => number; baseUrl?: string }): Provider<'openai-completions'>;
export function registerPikinsProvider(runtime: ModelRuntime): void;
