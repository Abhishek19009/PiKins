import { parentPort } from 'node:worker_threads';
import { HistoryIndex } from './history-index.js';
import type { HistoryRequest } from './history-types.js';

const index = new HistoryIndex();
parentPort!.on('message', (message: { id: number; request: HistoryRequest }) => {
  try { parentPort!.postMessage({ id: message.id, page: index.read(message.request) }); }
  catch (error) { parentPort!.postMessage({ id: message.id, error: error instanceof Error ? error.message : String(error) }); }
});
