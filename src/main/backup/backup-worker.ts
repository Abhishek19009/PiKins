import { parentPort, workerData } from 'node:worker_threads';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { collectBackup, prepareBackupContent } from './backup-content.js';
import { decryptBackup, encryptBackup, extractBackup } from './backup-archive.js';
import type { BackupJob } from './backup-jobs.js';

const job = workerData as BackupJob;
const progress = (status: string) => parentPort?.postMessage({ status });
async function run() {
  if (job.kind === 'create') {
    progress('Collecting current chats, referenced images, skills and settings…');
    const manifest = collectBackup(job.root, job.stage);
    progress('Compressing and encrypting the snapshot…');
    await encryptBackup(job.stage, job.output, job.passphrase, manifest);
    rmSync(job.stage,{recursive:true,force:true});
    return manifest;
  }
  if (job.kind === 'recovery') {
    progress('Preparing the local pre-restore recovery copy…');
    collectBackup(job.root, job.stage);
    return prepareBackupContent(job.stage, path.join(job.root, 'koofr-recovery'));
  }
  const zip = `${job.stage}.zip`;
  try {
    progress('Unlocking and validating the cloud snapshot…');
    await decryptBackup(job.input, zip, job.passphrase);
    await extractBackup(zip, job.stage);
    return prepareBackupContent(job.stage, job.root);
  } finally { rmSync(zip, { force: true }); }
}
void run().then(result => parentPort?.postMessage({ result }), error => parentPort?.postMessage({ error: error instanceof Error ? error.message : 'Could not prepare the snapshot.' }));
