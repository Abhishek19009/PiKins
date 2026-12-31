import { Worker } from 'node:worker_threads';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, openSync, closeSync, readSync, readFileSync, rmSync, ftruncateSync, fsyncSync } from 'node:fs';
import path from 'node:path';
import type { SessionHeader } from '@earendil-works/pi-coding-agent';
import type { Bot, Handoff } from '../../../shared/contracts/ipc.js';
import { transcriptRecord, type ArchivedUsage, type TranscriptArchive, type TranscriptRecord } from '../../../shared/chat/transcript.js';

export const ARCHIVE_JOURNAL = 'archive-transaction.json';
export const ARCHIVE_FILE = 'transcript.jsonl';
export const contextDigest = (context: unknown): string => createHash('sha256').update(JSON.stringify(context)).digest('hex');
export interface ArchivePlan {
  root: string; botId: string; file: string; leafId: string | null; header: SessionHeader;
  compactionId: string; keepIds: string[]; contextHash: string; sourceSize: number; sourceMtime: number;
  contextModel: { provider: string; modelId: string } | null; thinkingLevel: string;
  prior?: TranscriptArchive; totals: ArchivedUsage; hiddenTurnTimes: number[]; legacy: Handoff[];
}
export interface ArchiveStage { file: string; transcript: TranscriptArchive; archivedUsage: ArchivedUsage; images: import('../../../shared/media/media.js').ChatImage[]; }
export interface ArchiveJournal { version: 1; source: string; next: string; priorBytes: number; compactionId: string; sessionId: string; }
export function firstRecords(file: string, count: number): Record<string, any>[] {
  const fd = openSync(file, 'r'), bytes = Buffer.alloc(16384);
  try { const read = readSync(fd, bytes, 0, bytes.length, 0), lines = bytes.subarray(0, read).toString('utf8').split('\n');
    if(lines.length<=count)throw new Error('Chat checkpoint header is incomplete or oversized.');
    return lines.slice(0,count).map(line=>JSON.parse(line));
  } finally { closeSync(fd); }
}

export function sessionPath(root: string, botId: string, file: string): string {
  if (!/^[a-f0-9-]{36}$/.test(botId)) throw new Error('Invalid archive bot ID.');
  const directory = path.resolve(root, 'sessions', botId), resolved = path.resolve(file);
  if (path.dirname(resolved) !== directory || !/^[a-zA-Z0-9_.-]+\.(jsonl|json)$/.test(path.basename(resolved))) throw new Error('Archive path leaves the bot session folder.');
  for (const folder of [path.join(root, 'sessions'), directory, resolved]) if (existsSync(folder) && lstatSync(folder).isSymbolicLink()) throw new Error('Chat archive links are not permitted.');
  if (existsSync(resolved) && !lstatSync(resolved).isFile()) throw new Error('Chat archive is not a regular file.');
  return resolved;
}
export function archiveJournal(root: string, botId: string): string { return sessionPath(root, botId, path.join(root, 'sessions', botId, ARCHIVE_JOURNAL)); }

export function recoverArchive(root: string, bot: Bot): void {
  const journalFile = archiveJournal(root, bot.id); if (!existsSync(journalFile)) return;
  const value = JSON.parse(readFileSync(journalFile, 'utf8')) as ArchiveJournal;
  if (value.version !== 1 || typeof value.source !== 'string' || typeof value.next !== 'string' || !Number.isSafeInteger(value.priorBytes) || value.priorBytes < 0 || typeof value.compactionId !== 'string' || typeof value.sessionId !== 'string') throw new Error('Invalid archive recovery journal.');
  const source = sessionPath(root, bot.id, value.source), next = sessionPath(root, bot.id, value.next);
  if (source === next || !source.endsWith('.jsonl') || path.basename(source) === ARCHIVE_FILE || !/^active-[a-f0-9-]+\.jsonl$/.test(path.basename(next))) throw new Error('Invalid archive recovery target.');
  const archive = sessionPath(root, bot.id, path.join(root, 'sessions', bot.id, ARCHIVE_FILE));
  if (bot.sessionFile === next && bot.transcript?.compactionId === value.compactionId) {
    if (!existsSync(next) || !existsSync(archive) || lstatSync(archive).size < bot.transcript.bytes) throw new Error('Committed chat archive is incomplete; the original session was preserved.');
    const [header,boundary] = firstRecords(next,2);
    if(header?.type!=='session'||header.version!==3||header.id!==value.sessionId||boundary?.type!=='custom'||boundary.customType!=='pikins.transcript-boundary'||boundary.data?.compactionId!==value.compactionId)throw new Error('Committed checkpoint failed recovery validation; the original session was preserved.');
    rmSync(source, { force: true });
  } else if (bot.sessionFile === source && (bot.transcript?.bytes ?? 0) === value.priorBytes) {
    if (existsSync(archive)) {
      if (lstatSync(archive).size < value.priorBytes) throw new Error('Transcript archive lost committed content.');
      if (value.priorBytes) { const fd = openSync(archive, 'r+'); try { ftruncateSync(fd, value.priorBytes); fsyncSync(fd); } finally { closeSync(fd); } }
      else rmSync(archive);
    }
    rmSync(next, { force: true });
  } else throw new Error('Archive recovery does not match the saved conversation.');
  rmSync(journalFile);
}

export function* archivedRecords(archive: TranscriptArchive, expectedBotId?: string): Generator<TranscriptRecord> {
  const fd = openSync(archive.file, 'r'), buffer = Buffer.allocUnsafe(64 * 1024);
  let position = 0, chunks: Buffer[] = [], length = 0, header = false;
  try {
    if (!Number.isSafeInteger(archive.bytes) || archive.bytes <= 0 || lstatSync(archive.file).size < archive.bytes) throw new Error('Invalid transcript archive length.');
    while (position < archive.bytes) {
      const count = readSync(fd, buffer, 0, Math.min(buffer.length, archive.bytes - position), position); if (!count) throw new Error('Truncated transcript archive.');
      let start = 0;
      while (start < count) {
        const newline = buffer.indexOf(10, start), end = newline >= 0 && newline < count ? newline : count;
        chunks.push(Buffer.from(buffer.subarray(start, end))); length += end - start;
        if (length > 2 * 1024 * 1024) throw new Error('Transcript archive record exceeds the display limit.');
        if (end < count) {
          const value = JSON.parse(Buffer.concat(chunks, length).toString('utf8'));
          if (!header) {
            if (value.type !== 'transcript_archive' || value.version !== 1 || typeof value.id !== 'string' || expectedBotId && value.botId !== expectedBotId) throw new Error('Invalid transcript archive header.');
            header = true;
          } else yield transcriptRecord(value);
          chunks = []; length = 0;
        }
        start = end + 1;
      }
      position += count;
    }
    if (!header || length) throw new Error('Transcript archive commit is not a complete JSONL prefix.');
  } finally { closeSync(fd); }
}

export async function stageArchive(plan: ArchivePlan): Promise<ArchiveStage> {
  const worker = new Worker(new URL('./compaction-worker.js', import.meta.url));
  try {
    return await new Promise<ArchiveStage>((resolve, reject) => {
      worker.once('error', reject);
      worker.once('exit', code => reject(new Error(`Compaction archive worker exited (${code}).`)));
      worker.once('message', (message: { stage?: ArchiveStage; error?: string }) => message.error || !message.stage ? reject(new Error(message.error ?? 'Compaction archive failed.')) : resolve(message.stage));
      worker.postMessage(plan);
    });
  } finally { await worker.terminate(); }
}
