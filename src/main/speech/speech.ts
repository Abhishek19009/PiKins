import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { DEFAULT_SPEECH_MODEL, SPEECH_MAX_BYTES, SPEECH_MAX_MS, speechSettings, type SpeechModel, type SpeechSettings, type SpeechStatus } from '../../shared/speech/speech.js';
import type { SpeechCredential } from '../providers/openrouter-key.js';
import { responseText } from '../runtime/http-content.js';
import { redactSecrets } from '../security/redact.js';
const BASE = 'https://openrouter.ai/api/v1';
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
export function transcriptionModels(raw: unknown): SpeechModel[] {
  const data = object(raw).data;
  if (!Array.isArray(data)) throw new Error('OpenRouter returned an invalid transcription catalogue.');
  const models = new Map<string, SpeechModel>();
  for (const item of data) {
    const model = object(item), architecture = object(model.architecture);
    if (typeof model.id !== 'string' || model.id.length > 200 || !Array.isArray(architecture.output_modalities) || !architecture.output_modalities.includes('transcription')) continue;
    models.set(model.id, { id: model.id, name: typeof model.name === 'string' ? model.name.slice(0, 200) : model.id });
  }
  return [...models.values()].sort((a, b) => a.name.localeCompare(b.name));
}
export interface SpeechAudio { id: string; data: string; format: 'webm' | 'wav'; durationMs: number; }
export function parseSpeechAudio(raw: unknown): SpeechAudio {
  const value = object(raw);
  if (typeof value.id !== 'string' || !/^[a-f0-9-]{36}$/i.test(value.id) || typeof value.data !== 'string' || !value.data.length || value.data.length > Math.ceil(SPEECH_MAX_BYTES / 3) * 4 || value.data.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value.data) || !['webm', 'wav'].includes(String(value.format)) || typeof value.durationMs !== 'number' || !Number.isFinite(value.durationMs) || value.durationMs <= 0 || value.durationMs > SPEECH_MAX_MS + 3000) throw new Error('Invalid or oversized speech recording.');
  const bytes = Buffer.from(value.data, 'base64');
  if (!bytes.length || bytes.length > SPEECH_MAX_BYTES || bytes.toString('base64') !== value.data || value.format === 'wav' && (bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE') || value.format === 'webm' && bytes.subarray(0, 4).toString('hex') !== '1a45dfa3') throw new Error('Invalid audio format or recording size.');
  return { id: value.id, data: value.data, format: value.format as SpeechAudio['format'], durationMs: value.durationMs };
}
function apiFailure(raw: string, status: number, key?: string): Error {
  let detail = ''; try { const parsed = object(JSON.parse(raw)); detail = String(object(parsed.error).message ?? parsed.message ?? ''); } catch {  }
  if (key) detail = detail.split(key).join('[redacted]');
  detail = redactSecrets(detail).replace(/[A-Za-z0-9+/=]{160,}/g, '[redacted]').slice(0, 400);
  return new Error(`OpenRouter transcription API returned HTTP ${status}${detail ? `: ${detail}` : '.'}`);
}
export class SpeechService {
  private models: SpeechModel[] = [{ id: DEFAULT_SPEECH_MODEL, name: 'Qwen: Qwen3 ASR 0.6B' }];
  private updatedAt?: number;
  private refreshing?: Promise<SpeechStatus>;
  private pending = new Map<string, AbortController>();
  constructor(private settings: () => SpeechSettings, private credential: () => Promise<SpeechCredential>, private cacheFile?: string, private request: typeof fetch = fetch, private timeoutMs = 60_000) {
    if (cacheFile && existsSync(cacheFile)) try {
      if (readFileSync(cacheFile).length <= 1_000_000) {
        const saved = object(JSON.parse(readFileSync(cacheFile, 'utf8')));
        if (Array.isArray(saved.models) && saved.models.every(item => typeof object(item).id === 'string' && typeof object(item).name === 'string')) { this.models = saved.models.slice(0, 1000).map(item => { const model = object(item); return { id: String(model.id).slice(0, 200), name: String(model.name).slice(0, 200) }; }); if (typeof saved.updatedAt === 'number') this.updatedAt = saved.updatedAt; }
      }
    } catch {  }
  }
  async status(): Promise<SpeechStatus> {
    const auth = await this.credential(); return { configured: !!auth.key, source: auth.source, models: this.models.map(model => ({ ...model })), updatedAt: this.updatedAt };
  }
  refreshModels(): Promise<SpeechStatus> {
    if (this.refreshing) return this.refreshing;
    const operation = (async () => {
      const response = await this.request(`${BASE}/models?output_modalities=transcription`, { redirect: 'error', signal: AbortSignal.timeout(15_000), headers: { Accept: 'application/json' } });
      const body = await responseText(response, 1_000_000);
      if (!response.ok) throw apiFailure(body, response.status);
      const models = transcriptionModels(JSON.parse(body)), updatedAt = Date.now();
      if (this.cacheFile) { const temp = this.cacheFile + '.tmp'; writeFileSync(temp, JSON.stringify({ models, updatedAt }), { mode: 0o600 }); renameSync(temp, this.cacheFile); }
      this.models = models; this.updatedAt = updatedAt; return this.status();
    })();
    this.refreshing = operation; void operation.finally(() => { if (this.refreshing === operation) this.refreshing = undefined; }).catch(() => {}); return operation;
  }
  cancel(id: unknown): void { if (typeof id === 'string') this.pending.get(id)?.abort(); }
  cancelAll(): void { for (const controller of this.pending.values()) controller.abort(); }
  get busy(): boolean { return this.pending.size > 0; }
  async transcribe(raw: unknown): Promise<{ text: string }> {
    const audio = parseSpeechAudio(raw), settings = speechSettings(this.settings());
    if (!settings.enabled) throw new Error('Enable speech-to-text in Settings.');
    if (this.pending.size) throw new Error('Wait for the current transcription or cancel it first.');
    const controller = new AbortController(); this.pending.set(audio.id, controller);
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(this.timeoutMs)]);
    let key: string | undefined;
    try {
      const auth = await this.credential(); key = auth.key; signal.throwIfAborted();
      if (!auth.key) throw new Error('Configure OpenRouter in Providers or set OPENROUTER_API_KEY.');
      const response = await this.request(`${BASE}/audio/transcriptions`, { method: 'POST', redirect: 'error', signal, headers: { Authorization: `Bearer ${auth.key}`, 'Content-Type': 'application/json', 'X-OpenRouter-Title': 'PiKins' }, body: JSON.stringify({ model: settings.model, input_audio: { data: audio.data, format: audio.format } }) });
      const body = await responseText(response, 100_000); signal.throwIfAborted();
      if (!response.ok) throw apiFailure(body, response.status, auth.key);
      let result: Record<string, unknown>;
      try { result = object(JSON.parse(body)); } catch { throw new Error('OpenRouter returned an invalid transcription response.'); }
      if (typeof result.text !== 'string' || result.text.length > 12_000) throw new Error('OpenRouter returned an invalid or overly long transcript.');
      return { text: result.text.trim() };
    } catch (error) {
      if (controller.signal.aborted) throw new Error('Transcription cancelled.');
      if (signal.aborted) throw new Error('OpenRouter transcription timed out. Recording discarded; please try again.');
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(redactSecrets(key ? message.split(key).join('[redacted]') : message).replace(/[A-Za-z0-9+/=]{160,}/g, '[redacted]').slice(0, 600));
    } finally { this.pending.delete(audio.id); }
  }
}
