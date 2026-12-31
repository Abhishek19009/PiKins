import { Worker } from 'node:worker_threads';
import type { BackupManifest } from './backup-content.js';
export type BackupJob =
  | { kind: 'create'; root: string; stage: string; output: string; passphrase: string }
  | { kind: 'prepare'; root: string; stage: string; input: string; passphrase: string }
  | { kind: 'recovery'; root: string; stage: string };

export async function backupJob(job: BackupJob, progress: (status: string) => void): Promise<BackupManifest> {
  const worker = new Worker(new URL('./backup-worker.js', import.meta.url), { workerData: job });
  try {
    return await new Promise<BackupManifest>((resolve, reject) => {
      worker.on('message', (message: { status?: string; error?: string; result?: BackupManifest }) => {
        if (message.status) progress(message.status);
        if (message.error) reject(new Error(message.error));
        if (message.result) resolve(message.result);
      });
      worker.once('error', reject);
      worker.once('exit', code => reject(new Error(`Snapshot worker stopped unexpectedly (${code}).`)));
    });
  } finally { await worker.terminate(); }
}
