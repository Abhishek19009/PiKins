import type { Message } from '../../shared/contracts/ipc.js';

export function takeTranscriptRecord<T extends { time?: number; draft?: boolean }>(records: Map<string, T>, key: string, message: Message | undefined, wanted: ReadonlySet<string>): T | undefined {
  const existing = records.get(key);
  if (existing || message?.role !== 'assistant' || message.time === undefined) return existing;
  for (const [previous, record] of records) {
    if (!wanted.has(previous) && record.draft && record.time === message.time) {
      records.delete(previous); records.set(key, record); return record;
    }
  }
  return undefined;
}
