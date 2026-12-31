import { parentPort, workerData } from 'node:worker_threads';
import type { SummaryQuery } from '../../shared/chat/memory/summary-memory.js';
import { ProfileDatabase, type ProfileChanges } from './profile-database.js';

const db = new ProfileDatabase((workerData as { file: string }).file);
parentPort!.on('message', (request: { id: number; kind: 'commit' | 'close' | 'summaries'; changes?: ProfileChanges; revision?: number; botId?: string; query?: SummaryQuery }) => {
  try {
    if (request.kind === 'close') { db.close(); parentPort!.postMessage({ id: request.id }); parentPort!.close(); }
    else if (request.kind === 'summaries') parentPort!.postMessage({ id: request.id, result: db.summaries(request.botId!, request.query!) });
    else parentPort!.postMessage({ id: request.id, revision: db.commit(request.changes!, request.revision!) });
  } catch (error) { parentPort!.postMessage({ id: request.id, error: error instanceof Error ? error.message : String(error) }); }
});
