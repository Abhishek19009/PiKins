import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync, renameSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { BACKUP_MAX_BYTES, type KoofrState, type CloudSnapshot, type BackupSummary } from '../../../shared/backup/backup.js';
import { KoofrClient } from './koofr-client.js';
import { backupJob } from '../../backup/backup-jobs.js';
import { validatePassphrase } from '../../backup/backup-archive.js';
import { mergeRestoredModels } from '../../backup/backup-content.js';
import { atomicJson, finishRestore, installRestore } from '../../backup/backup-restore.js';
import type { AppData } from '../../../shared/contracts/ipc.js';

interface Connection { enabled: boolean; email: string; lastBackupAt?: number; }
export interface BackupSecretStorage { available(): boolean; encrypt(value: string): Buffer; decrypt(value: Buffer): string; }
export interface BackupHooks {
  suspend(): (() => void) | Promise<() => void>;
  confirm(summary: BackupSummary): Promise<boolean>;
  shutdown(): Promise<void>;
  browserIds(): string[];
  clearBrowser(id: string): Promise<void>;
  restart(): void;
}
const object = (v: unknown): Record<string, unknown> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};

export class KoofrBackup {
  private connection: Connection = { enabled: false, email: '' };
  private running = false;
  private status = 'Disabled. No cloud requests or automatic backups.';
  private readonly configFile: string;
  private readonly secretFile: string;
  constructor(private readonly root: string, private readonly secrets: BackupSecretStorage, private readonly hooks: BackupHooks, private readonly clientFactory = (email: string, password: string) => new KoofrClient(email, password)) {
    this.configFile = path.join(root, 'koofr.json'); this.secretFile = path.join(root, 'koofr-password.dpapi');
    if (existsSync(this.configFile)) {
      try {
        if (lstatSync(this.configFile).isSymbolicLink() || lstatSync(this.configFile).size > 16000) throw new Error('Unsafe config.');
        const raw: unknown = JSON.parse(readFileSync(this.configFile, 'utf8')), cfg = object(raw);
        this.connection = { enabled: cfg.enabled === true, email: typeof cfg.email === 'string' ? cfg.email.slice(0, 320) : '', lastBackupAt: typeof cfg.lastBackupAt === 'number' && Number.isSafeInteger(cfg.lastBackupAt) ? cfg.lastBackupAt : undefined };
      } catch { this.status = 'Koofr is disabled because its local settings could not be read. Re-enter the connection to repair them; other PiKins data is unaffected.'; }
    }
    if (this.connection.enabled) this.status = 'Manual backups only. Enter a connection, then Test connection or Backup.';
  }
  get busy(): boolean { return this.running; }
  state(): KoofrState { return { ...this.connection, passwordSet: existsSync(this.secretFile), secureStorage: this.secrets.available(), busy: this.running, status: this.status }; }
  configure(raw: unknown): KoofrState {
    if (this.running) throw new Error('Wait for the Koofr operation to finish.');
    const input = object(raw), next = { ...this.connection };
    if (input.enabled !== undefined) { if (typeof input.enabled !== 'boolean') throw new Error('Invalid Koofr enable choice.'); next.enabled = input.enabled; }
    if (input.email !== undefined) {
      if (typeof input.email !== 'string' || input.email.length > 320 || /[:\r\n]/.test(input.email) || input.email.trim() && !/^[^\s@]+@[^\s@]+$/.test(input.email.trim())) throw new Error('Enter a valid Koofr email.');
      next.email = input.email.trim();
    }
    if (input.password !== undefined && (typeof input.password !== 'string' || input.password.length > 1024 || /[\r\n]/.test(input.password))) throw new Error('Invalid Koofr app password.');
    const password = input.password as string | undefined;
    if (password) {
      if (!next.email) throw new Error('Enter your Koofr email first.');
      if (!this.secrets.available()) throw new Error('OS secure storage is unavailable. PiKins will not save an app password in plaintext.');
      if (existsSync(this.secretFile) && lstatSync(this.secretFile).isSymbolicLink()) throw new Error('Koofr credential file cannot be a link.');
      const temp = `${this.secretFile}.${randomUUID()}.tmp`;
      try { writeFileSync(temp, this.secrets.encrypt(JSON.stringify({ email: next.email, password })), { mode: 0o600, flag: 'wx' }); renameSync(temp, this.secretFile); }
      finally { rmSync(temp, { force: true }); }
    } else if (next.email !== this.connection.email) rmSync(this.secretFile, { force: true });
    atomicJson(this.configFile, next); this.connection = next;
    this.status = next.enabled ? 'Connection saved. Backups run only when you click Backup.' : 'Disabled. Saved connection retained; no cloud requests.';
    return this.state();
  }
  private client(): KoofrClient {
    if (!this.connection.enabled) throw new Error('Enable Koofr in Settings first.');
    if (!this.connection.email || !existsSync(this.secretFile)) throw new Error('Save your Koofr email and app password first.');
    if (!this.secrets.available()) throw new Error('OS secure storage is unavailable. Cannot unlock your Koofr app password.');
    if (lstatSync(this.secretFile).isSymbolicLink() || lstatSync(this.secretFile).size > 16000) throw new Error('Unsafe Koofr credential file.');
    let credential: Record<string, unknown>;
    try { credential = object(JSON.parse(this.secrets.decrypt(readFileSync(this.secretFile)))); } catch { throw new Error('Cannot unlock the saved Koofr app password. Save a new app password on this machine.'); }
    if (credential.email !== this.connection.email || typeof credential.password !== 'string' || !credential.password) throw new Error('Save an app password for this Koofr email.');
    return this.clientFactory(this.connection.email, credential.password);
  }
  private async operation<T>(label: string, snapshot: boolean, run: (client: KoofrClient, work: string) => Promise<T>): Promise<T> {
    if (this.running) throw new Error('Another Koofr operation is running.');
    const client = this.client();
    this.running = true; this.status = label;
    let release: () => void = () => {};
    const work = path.join(this.root, '.koofr-work', randomUUID()); let created = false;
    try {
      if(snapshot)release = await this.hooks.suspend();
      const parent = path.dirname(work);
      if (existsSync(parent) && lstatSync(parent).isSymbolicLink()) throw new Error('Koofr staging directory cannot be linked.');
      mkdirSync(work, { recursive: true, mode: 0o700 }); created = true; return await run(client, work);
    }
    catch (error) { this.status = error instanceof Error ? error.message : 'Koofr operation failed.'; throw error; }
    finally { try { if(created)rmSync(work, { recursive: true, force: true }); } finally { this.running = false; release(); } }
  }
  async test(): Promise<KoofrState> {
    await this.operation('Testing the Koofr connection…', false, async client => { this.status = await client.test(); }); return this.state();
  }
  async backup(passphrase: unknown): Promise<KoofrState> {
    validatePassphrase(passphrase);
    await this.operation('Preparing your snapshot…', true, async (client, work) => {
      const output = path.join(work, 'snapshot.pkbak');
      const manifest = await backupJob({ kind: 'create', root: this.root, stage: path.join(work, 'content'), output, passphrase }, status => { this.status = status; });
      if (manifest.bytes > BACKUP_MAX_BYTES) throw new Error('Snapshot exceeds the 500 MB limit.');
      this.status = 'Uploading encrypted snapshot to Koofr…'; await client.upload(output, manifest.createdAt);
      this.connection.lastBackupAt = manifest.createdAt;
      try {
        atomicJson(this.configFile, this.connection);
        this.status = 'Backup saved. Koofr keeps Latest and Previous; no cleared chat archives or workspace files were uploaded.';
      } catch { this.status = 'Backup saved to Koofr, but its local last-backup time could not be persisted. The cloud snapshots are intact.'; }
    }); return this.state();
  }
  async restore(which: unknown, passphrase: unknown): Promise<KoofrState> {
    if (which !== 'latest' && which !== 'previous') throw new Error('Choose Latest or Previous.'); validatePassphrase(passphrase);
    await this.operation('Downloading the selected encrypted snapshot…', true, async (client, work) => {
      const input = path.join(work, 'snapshot.pkbak'), next = path.join(work, 'next'), recovery = path.join(work, 'recovery');
      await client.download(which as CloudSnapshot, input);
      const manifest = await backupJob({ kind: 'prepare', root: this.root, stage: next, input, passphrase }, status => { this.status = status; });
      rmSync(input,{force:true});
      this.status = 'Snapshot validated. Waiting for your restore confirmation…';
      if (!await this.hooks.confirm(manifest)) { this.status = 'Restore cancelled. Your current configuration and chats were not changed.'; return; }
      await backupJob({ kind: 'recovery', root: this.root, stage: recovery }, status => { this.status = status; });
      const models = path.join(this.root, 'pi', 'models.json');
      if (existsSync(models)) {
        if (lstatSync(models).isSymbolicLink() || lstatSync(models).size > 16 * 1024 * 1024) throw new Error('Local provider configuration is unsafe.');
        const current = JSON.parse(readFileSync(models, 'utf8')), restored = JSON.parse(readFileSync(path.join(next, 'pi/models.json'), 'utf8'));
        atomicJson(path.join(next, 'pi/models.json'), mergeRestoredModels(current, restored));
      }
      const incoming = JSON.parse(readFileSync(path.join(next, 'pikins.json'), 'utf8')) as AppData;
      const browserIds = [...this.hooks.browserIds(), ...incoming.bots.map(b => b.id)];
      this.status = 'Installing restored state and clearing bot browser logins…';
      try {
        await this.hooks.shutdown();
        installRestore(this.root, next, recovery, browserIds);
        await finishRestore(this.root, id => this.hooks.clearBrowser(id));
        this.status = 'Restore complete. Restarting PiKins…';
      } finally { this.hooks.restart(); }
    }); return this.state();
  }
}
