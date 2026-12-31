import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync, rmSync } from "node:fs";
import { randomUUID } from 'node:crypto';
import path from "node:path";
import { safeStorage } from "electron";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
type Credentials = NonNullable<NonNullable<Parameters<typeof ModelRuntime.create>[0]>["credentials"]>;
type Credential = Awaited<ReturnType<Credentials["read"]>>;
const encryptedStorage = () => safeStorage.isEncryptionAvailable() && !(process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text');
export class SecureCredentials implements Credentials {
  private data: Record<string, NonNullable<Credential>> = {};
  private queue: Promise<unknown> = Promise.resolve();
  private file: string;
  error?: string;
  constructor(root: string) {
    mkdirSync(root, {recursive:true});this.file=path.join(root,"credentials.dpapi");
    this.reload();
  }
  reload(): void {
    this.data = {};
    try {
      if (existsSync(this.file)) {
        const stat = lstatSync(this.file);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4 * 1024 * 1024 || !encryptedStorage()) throw new Error('Locked credentials');
        const value: unknown = JSON.parse(safeStorage.decryptString(readFileSync(this.file)));
        if (!value || typeof value !== 'object' || Array.isArray(value) || Object.values(value).some(c => {
          if (!c || typeof c !== 'object' || Array.isArray(c)) return true;
          const credential = c as Record<string, unknown>;
          if (credential.type === 'api_key') return credential.key !== undefined && typeof credential.key !== 'string' || credential.env !== undefined && (!credential.env || typeof credential.env !== 'object' || Array.isArray(credential.env) || Object.values(credential.env).some(value => typeof value !== 'string'));
          return credential.type !== 'oauth' || typeof credential.access !== 'string' || typeof credential.refresh !== 'string' || !Number.isFinite(credential.expires);
        })) throw new Error('Invalid credentials');
        this.data = value as typeof this.data;
      }
      this.error = undefined;
    } catch {
      this.error = 'Stored provider credentials could not be unlocked. Their original file is preserved. Retry unlock in Settings → Providers, or archive it and reconnect on this computer.';
    }
  }
  async archiveLocked(): Promise<void> {
    await this.queue.catch(() => {});
    if (!this.error) throw new Error('Credentials are not locked. No recovery file was changed.');
    if (!encryptedStorage()) throw new Error('OS secure storage is unavailable. Restore secure storage before reconnecting; environment providers remain available.');
    const stat = lstatSync(this.file);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Repair the unsafe credential path before reconnecting.');
    renameSync(this.file, `${this.file}.recovery-${randomUUID()}`);
    this.data = {}; this.error = undefined;
  }
  read(providerId: string): Promise<Credential> {return Promise.resolve(Object.hasOwn(this.data,providerId)?this.data[providerId]:undefined);}
  list(): Promise<readonly {providerId:string;type:"api_key"|"oauth"}[]> {return Promise.resolve(Object.entries(this.data).map(([providerId,c])=>({providerId,type:c.type})));}
  modify(providerId: string, fn: (current: Credential) => Promise<Credential>): Promise<Credential> {
    const work=this.queue.catch(()=>{}).then(async()=>{
      if (this.error) throw new Error(this.error);
      const next=await fn(Object.hasOwn(this.data,providerId)?this.data[providerId]:undefined);
      if(next){const updated={...this.data,[providerId]:next};this.persist(updated);this.data=updated;}
      return next??(Object.hasOwn(this.data,providerId)?this.data[providerId]:undefined);
    });this.queue=work;return work;
  }
  delete(providerId: string): Promise<void> {
    const work=this.queue.catch(()=>{}).then(()=>{if(this.error)throw new Error(this.error);const updated={...this.data};delete updated[providerId];this.persist(updated);this.data=updated;});
    this.queue=work;return work;
  }
  private persist(data: typeof this.data): void {
    if(this.error)throw new Error(this.error);
    if(!encryptedStorage())throw new Error("OS secure storage unavailable. Configure an environment provider instead.");
    const temp=`${this.file}.${randomUUID()}.tmp`;
    try { writeFileSync(temp,safeStorage.encryptString(JSON.stringify(data)),{mode:0o600,flag:'wx',flush:true});renameSync(temp,this.file); }
    finally { rmSync(temp,{force:true}); }
  }
}
