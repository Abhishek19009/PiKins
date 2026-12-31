import { execFile } from 'node:child_process';
import type { ModelRuntime } from '@earendil-works/pi-coding-agent';
export interface SpeechCredential { key?: string; source: 'environment' | 'saved' | 'none'; }
let cached: { at: number; value?: string } | undefined;
export async function openRouterEnvironmentKey(): Promise<string | undefined> {
  if (process.env.OPENROUTER_API_KEY?.trim()) return process.env.OPENROUTER_API_KEY.trim();
  if (process.platform !== 'win32') return undefined;
  if (cached && Date.now() - cached.at < 30_000) return cached.value;
  const value = await new Promise<string | undefined>(resolve => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "[Environment]::GetEnvironmentVariable('OPENROUTER_API_KEY','User')"], { encoding: 'utf8', windowsHide: true, timeout: 5000, maxBuffer: 20_000 }, (error, stdout) => resolve(error ? undefined : stdout.trim() || undefined));
  });
  cached = { at: Date.now(), value }; return value;
}
export async function speechCredential(runtime: Pick<ModelRuntime, 'getAuth'> | null, environment = openRouterEnvironmentKey): Promise<SpeechCredential> {
  const env = await environment(); if (env) return { key: env, source: 'environment' };
  const key = (await runtime?.getAuth('openrouter', { signal: AbortSignal.timeout(5000) }))?.auth.apiKey;
  return key ? { key, source: 'saved' } : { source: 'none' };
}
export async function saveSpeechKey(runtime: Pick<ModelRuntime, 'login'> | null, raw: unknown): Promise<void> {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 10_000 || /[\r\n\x00]/.test(raw)) throw new Error('Enter a valid OpenRouter API key.');
  if (!runtime) throw new Error('The OpenRouter connection is not ready.');
  await runtime.login('openrouter', 'api_key', { signal: AbortSignal.timeout(15_000), prompt: async () => raw.trim(), notify: () => {} });
}
