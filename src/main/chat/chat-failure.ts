import { TaskStopped } from '../agents/task-stopped.js';
import { redactSecrets } from '../security/redact.js';

export function chatFailureMessage(error: unknown): string {
  const detail = redactSecrets(error instanceof Error ? error.message : String(error)).replace(/\s+/g, ' ').trim();
  if (error instanceof TaskStopped || error instanceof Error && error.name === 'AbortError' || /^(?:This task was stopped\.|This operation was aborted\.|DocFoo request stopped\.|Project task stopped\.)/.test(detail)) return 'Task stopped.';
  return detail ? `Couldn't finish: ${detail.slice(0, 200)}` : "Couldn't finish that response.";
}
