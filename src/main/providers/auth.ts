import { randomUUID } from 'node:crypto';
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type {
  AuthEventInfo,
  AuthMethodInfo,
  AuthProviderInfo,
  AuthPromptInfo,
} from "../../shared/contracts/ipc.js";

type LoginInteraction = Parameters<ModelRuntime["login"]>[2];
type AuthPromptLike = Parameters<LoginInteraction["prompt"]>[0];
type AuthEventLike = Parameters<LoginInteraction["notify"]>[0];
type AuthType = Parameters<ModelRuntime["login"]>[1];
type CredentialInfo = Awaited<ReturnType<ModelRuntime["listCredentials"]>>[number];

export interface AuthBridge {
  sendPrompt(prompt: AuthPromptInfo): void;
  sendEvent(event: AuthEventInfo): void;
  openExternal(url: string): void;
}

interface LoginAttempt { id: string; controller: AbortController; }
interface PendingPrompt {
  attempt: LoginAttempt;
  resolve(value: string): void;
  reject(error: Error): void;
}

export class AuthController {
  private readonly runtime: () => ModelRuntime | null;
  private readonly bridge: AuthBridge;
  private readonly pending = new Map<string, PendingPrompt>();
  private nextId = 0;
  private attempt: LoginAttempt | null = null;

  constructor(runtime: () => ModelRuntime | null, bridge: AuthBridge) {
    this.runtime = runtime;
    this.bridge = bridge;
  }

  get busy(): boolean { return this.attempt !== null; }

  async providers(): Promise<AuthProviderInfo[]> {
    const runtime = this.runtime();
    if (!runtime) return [];
    let credentials: readonly CredentialInfo[] = [];
    try {
      credentials = await runtime.listCredentials();
    } catch {
    }
    const credentialType = new Map<string, "api_key" | "oauth">(
      credentials.map((info) => [info.providerId, info.type]),
    );
    return runtime
      .getProviders()
      .map((provider) => {
        const methods: AuthMethodInfo[] = [];
        if (provider.auth.oauth && provider.id !== 'openai') {
          methods.push({
            type: "oauth",
            name: provider.auth.oauth.name,
            loginLabel: provider.auth.oauth.loginLabel,
            isSubscription: provider.auth.oauth.isSubscription,
            canLogin: typeof provider.auth.oauth.login === "function",
          });
        }
        if (provider.auth.apiKey) {
          methods.push({
            type: "api_key",
            name: provider.auth.apiKey.name,
            canLogin: typeof provider.auth.apiKey.login === "function",
          });
        }
        const status = runtime.getProviderAuthStatus(provider.id);
        return {
          id: provider.id,
          name: provider.name,
          methods,
          configured: status?.configured ?? false,
          source: status?.source,
          label: status?.label,
          credentialType: credentialType.get(provider.id),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async login(providerId: string, type: AuthType, loginId: string = randomUUID()): Promise<{ ok: boolean; error?: string }> {
    const runtime = this.runtime();
    if (!runtime) return { ok: false, error: "The agent is not ready yet. Try again in a moment." };
    if (providerId === 'openai' && type !== 'api_key') return { ok: false, error: 'OpenAI connects with an API key. Choose Add key.' };
    this.cancel();
    const attempt: LoginAttempt = { id: loginId, controller: new AbortController() }, signal = attempt.controller.signal;
    this.attempt = attempt;
    let aborted!: () => void;
    const cancelled = new Promise<never>((_resolve, reject) => {
      aborted = () => reject(new Error('Login cancelled.'));
      signal.addEventListener('abort', aborted, { once: true });
    });
    void cancelled.catch(() => {});
    try {
      this.bridge.sendEvent({ kind: 'login_state', loginId, state: 'running' });
      signal.throwIfAborted();
      await Promise.race([runtime.login(providerId, type, {
        signal,
        prompt: (prompt) => this.prompt(prompt, attempt),
        notify: (event) => { if (this.attempt === attempt && !signal.aborted) this.notify(event, loginId); },
      }), cancelled]);
      signal.throwIfAborted();
      return { ok: true };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    } finally {
      signal.removeEventListener('abort', aborted);
      if (this.attempt === attempt) this.attempt = null;
      this.failPending(new Error('Login finished.'), attempt);
      this.bridge.sendEvent({ kind: 'login_state', loginId, state: 'finished' });
    }
  }

  async logout(providerId: string): Promise<{ ok: boolean; error?: string }> {
    const runtime = this.runtime();
    if (!runtime) return { ok: false, error: "The agent is not ready yet." };
    try {
      await runtime.logout(providerId);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  }

  respond(id: string, value: string): void {
    const entry = this.pending.get(id);
    if (!entry) return;
    if (this.attempt !== entry.attempt || entry.attempt.controller.signal.aborted) { entry.reject(new Error('Login cancelled.')); return; }
    entry.resolve(value);
  }

  cancel(loginId?: string): void {
    const attempt = this.attempt;
    if (!attempt || loginId !== undefined && loginId !== attempt.id) return;
    this.attempt = null;
    attempt.controller.abort();
    this.failPending(new Error('Login cancelled.'), attempt);
  }

  private prompt(prompt: AuthPromptLike, attempt: LoginAttempt): Promise<string> {
    if (this.attempt !== attempt || attempt.controller.signal.aborted) return Promise.reject(new Error('Login cancelled.'));
    if (prompt.signal?.aborted) return Promise.reject(new Error('Prompt cancelled.'));
    const id = `auth-${++this.nextId}`, loginId = attempt.id;
    const info: AuthPromptInfo =
      prompt.type === "select"
        ? {
            id, loginId,
            kind: "select",
            message: prompt.message,
            options: prompt.options.map((option) => ({
              id: option.id,
              label: option.label,
              description: option.description,
            })),
          }
        : {
            id, loginId,
            kind: prompt.type,
            message: prompt.message,
            placeholder: prompt.placeholder,
          };
    return new Promise<string>((resolve, reject) => {
      const abort = () => finish(undefined, new Error('Prompt cancelled.'));
      const finish = (value?: string, error?: Error) => {
        if (!this.pending.delete(id)) return;
        attempt.controller.signal.removeEventListener('abort', abort);
        prompt.signal?.removeEventListener('abort', abort);
        if (error) reject(error); else resolve(value!);
      };
      this.pending.set(id, { attempt, resolve: value => finish(value), reject: error => finish(undefined, error) });
      attempt.controller.signal.addEventListener('abort', abort, { once: true });
      prompt.signal?.addEventListener('abort', abort, { once: true });
      try { this.bridge.sendPrompt(info); } catch (error) { finish(undefined, new Error(errorMessage(error))); }
    });
  }

  private notify(event: AuthEventLike, loginId: string): void {
    switch (event.type) {
      case "info":
        this.bridge.sendEvent({
          kind: "info", loginId,
          message: event.message,
          links: event.links?.map((link) => ({ url: link.url, label: link.label })),
        });
        break;
      case "auth_url":
        this.bridge.sendEvent({ kind: "auth_url", loginId, url: event.url, instructions: event.instructions });
        this.bridge.openExternal(event.url);
        break;
      case "device_code":
        this.bridge.sendEvent({
          kind: "device_code", loginId,
          userCode: event.userCode,
          verificationUri: event.verificationUri,
          intervalSeconds: event.intervalSeconds,
          expiresInSeconds: event.expiresInSeconds,
        });
        break;
      case "progress":
        this.bridge.sendEvent({ kind: "progress", loginId, message: event.message });
        break;
    }
  }

  private failPending(error: Error, attempt: LoginAttempt): void {
    for (const entry of this.pending.values()) if (entry.attempt === attempt) entry.reject(error);
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
