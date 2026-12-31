import { parentPort, workerData } from 'node:worker_threads';
import { extractDocfooArchive, type DocfooImportKind } from './docfoo-import.js';

const job = workerData as { input: string; destination: string; kind: DocfooImportKind };
try { parentPort!.postMessage({ archive: await extractDocfooArchive(job.input, job.destination, job.kind) }); }
catch (error) { parentPort!.postMessage({ error: error instanceof Error ? error.message : String(error) }); }
