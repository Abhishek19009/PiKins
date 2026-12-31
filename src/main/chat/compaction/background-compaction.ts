import { createAgentSession, SessionManager, SettingsManager, type AgentSession, type ResourceLoader, type SessionEntry, type CompactionResult } from '@earendil-works/pi-coding-agent';

export const COMPACTION_RETRY_MS = 60_000;

export async function compactSnapshot(source: AgentSession, entries: SessionEntry[], resourceLoader: ResourceLoader, signal: AbortSignal): Promise<CompactionResult> {
  signal.throwIfAborted();
  const model = source.model;
  if (!model) throw new Error('The chat model is unavailable.');
  const manager = SessionManager.inMemory(source.sessionManager.getCwd(), { id: source.sessionId }, [source.sessionManager.getHeader()!, ...entries]);
  const { session } = await createAgentSession({
    cwd: manager.getCwd(), modelRuntime: source.modelRuntime, model,
    thinkingLevel: source.thinkingLevel, sessionManager: manager,
    settingsManager: SettingsManager.inMemory(source.settingsManager.getSettings()),
    resourceLoader, noTools: 'all',
  });
  const cancel = () => session.abortCompaction();
  signal.addEventListener('abort', cancel, { once: true });
  try {
    signal.throwIfAborted();
    const unsubscribe = session.subscribe(event => { if (event.type === 'compaction_start' && signal.aborted) cancel(); });
    try {
      const result = await session.compact();
      signal.throwIfAborted();
      return result;
    } finally { unsubscribe(); }
  } finally {
    signal.removeEventListener('abort', cancel);
    session.dispose();
  }
}
