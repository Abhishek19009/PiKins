import { chmodSync, existsSync, lstatSync, openSync, closeSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import type { AppData } from '../../shared/contracts/ipc.js';
import { BACKUP_MAX_BYTES } from '../../shared/backup/backup.js';
import type { MemorySummary, SummaryQuery } from '../../shared/chat/memory/summary-memory.js';
import { createSummarySchema, insertMemorySummaries, allMemorySummaries, queryMemorySummaries } from '../chat/memory/summary-database.js';

export const PROFILE_DATABASE = 'pikins.sqlite';
export const PROFILE_TABLES = ['settings', 'bots', 'routines', 'approvals', 'handoffs', 'skills', 'docfoo_queries', 'study_documents', 'composio_grants', 'composio_audit', 'bot_handles', 'bot_identities'] as const;
export type ProfileTable = typeof PROFILE_TABLES[number];
export interface ProfileRow { table: ProfileTable; id: string; ordinal: number; value: unknown; }
export interface ProfileChanges { put: ProfileRow[]; remove: Array<{ table: ProfileTable; id: string }>; summaries?: MemorySummary[]; }
const arrays = ['bots', 'routines', 'approvals', 'handoffs', 'skills'] as const;
const rowKey = (row: Pick<ProfileRow, 'table' | 'id'>): string => `${row.table}\0${row.id}`;
export { rowKey };

export function profileRows(data: AppData): ProfileRow[] {
  const rows: ProfileRow[] = [];
  const list = (table: ProfileTable, values: readonly unknown[]) => values.forEach((value, ordinal) => {
    const id = (value as { id?: unknown })?.id;
    if (typeof id !== 'string' || !id) throw new Error(`Invalid ${table} record ID.`);
    rows.push({ table, id, ordinal, value });
  });
  const setting = (id: string, value: unknown) => { if (value !== undefined) rows.push({ table: 'settings', id, ordinal: 0, value }); };
  for (const [key, value] of Object.entries(data)) {
    if ((arrays as readonly string[]).includes(key)) list(key as ProfileTable, value ?? []);
    else if (key === 'docfoo') {
      const { queries = [], studyDocuments = [], ...config } = data.docfoo!;
      setting('docfoo', config); list('docfoo_queries', queries); list('study_documents', studyDocuments);
    } else if (key === 'composio') {
      const { grants = [], audit = [], ...config } = data.composio!;
      setting('composio', config); list('composio_grants', grants); list('composio_audit', audit);
    } else if (key === 'botHandles' || key === 'botIdentities') {
      for (const [id, record] of Object.entries(value ?? {})) rows.push({ table: key === 'botHandles' ? 'bot_handles' : 'bot_identities', id, ordinal: 0, value: record });
    } else setting(key, value);
  }
  const ids = new Set<string>();
  for (const row of rows) { const key = rowKey(row); if (ids.has(key)) throw new Error(`Duplicate ${row.table} ID: ${row.id}`); ids.add(key); }
  return rows;
}

export class ProfileDatabase {
  private readonly db: DatabaseSync;
  private closed=false;
  snapshotRevision=0;
  snapshotSummaries: MemorySummary[] = [];
  constructor(readonly file: string, readonly readOnly = false) {
    for (const name of [file, `${file}-wal`, `${file}-shm`]) {
      if (existsSync(name) && (lstatSync(name).isSymbolicLink() || !lstatSync(name).isFile())) throw new Error(`Unsafe profile database: ${name}`);
    }
    const fresh = !existsSync(file);
    if (readOnly && fresh) throw new Error('Profile database is missing.');
    if (fresh) closeSync(openSync(file, 'wx', 0o600));
    this.db = new DatabaseSync(file, { readOnly });
    try {
      this.db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;');
      const version = Number(this.db.prepare('PRAGMA user_version').get()!.user_version);
      if (![0,1,2].includes(version)) throw new Error(`Unsupported profile database schema ${version}.`);
      if (version === 0) {
        if (!fresh) {
          const tables = this.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
          if (tables.length || readOnly) throw new Error('Unrecognized profile database. It was not overwritten.');
        }
        this.db.exec('BEGIN IMMEDIATE');
        try {
          this.db.exec('CREATE TABLE profile_state (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL CHECK(revision>=0), legacy_pending INTEGER NOT NULL DEFAULT 0 CHECK(legacy_pending IN(0,1))) STRICT;');
          for (const table of PROFILE_TABLES) this.db.exec(`CREATE TABLE ${table} (id TEXT PRIMARY KEY, ordinal INTEGER NOT NULL, value TEXT NOT NULL CHECK(json_valid(value))) STRICT;`);
          for (const table of ['routines', 'approvals', 'composio_grants', 'composio_audit']) this.db.exec(`CREATE INDEX ${table}_bot ON ${table}(json_extract(value,'$.botId'));`);
          for (const table of ['handoffs', 'docfoo_queries', 'approvals']) this.db.exec(`CREATE INDEX ${table}_status ON ${table}(json_extract(value,'$.status'));`);
          this.db.exec('PRAGMA user_version=1; COMMIT;');
        } catch (error) { this.db.exec('ROLLBACK'); throw error; }
      }
      if (version < 2 && !readOnly) {
        this.db.exec('BEGIN IMMEDIATE');
        try { createSummarySchema(this.db); this.db.exec('PRAGMA user_version=2; COMMIT;'); }
        catch (error) { this.db.exec('ROLLBACK'); throw error; }
      }
      if (!readOnly) { chmodSync(file, 0o600); this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;'); }
    } catch (error) { this.db.close(); throw error; }
  }
  get revision(): number { return Number(this.db.prepare('SELECT revision FROM profile_state WHERE id=1').get()?.revision ?? 0); }
  get legacyPending(): boolean { return this.db.prepare('SELECT legacy_pending FROM profile_state WHERE id=1').get()?.legacy_pending === 1; }
  finishLegacyImport(): void { this.db.prepare('UPDATE profile_state SET legacy_pending=0 WHERE id=1').run(); }
  load(includeSummaries = false, summaryMaxBytes = BACKUP_MAX_BYTES): AppData | undefined {
    this.db.exec('BEGIN');
    try {
      const state=this.db.prepare('SELECT revision,legacy_pending FROM profile_state WHERE id=1').get(), initialized=!!state;
      this.snapshotRevision=Number(state?.revision??0);
      if(state&&(!Number.isSafeInteger(this.snapshotRevision)||this.snapshotRevision<0||![0,1].includes(Number(state.legacy_pending))))throw new Error('Invalid profile database metadata. It was not overwritten.');
      const records = new Map<ProfileTable, Array<{ id: string; value: unknown }>>();
      for (const table of PROFILE_TABLES) records.set(table, this.db.prepare(`SELECT id,ordinal,value FROM ${table} ORDER BY ordinal,id`).all().map(row => {
        const id=String(row.id),value:unknown=JSON.parse(String(row.value));
        const entity=!['settings','bot_handles','bot_identities'].includes(table);
        if(!id||!Number.isSafeInteger(Number(row.ordinal))||Number(row.ordinal)<0||entity&&(!value||typeof value!=='object'||(value as {id?:unknown}).id!==id))throw new Error(`Invalid ${table} database record. It was not overwritten.`);
        return {id,value};
      }));
      if (!initialized) {
        if ([...records.values()].some(rows => rows.length)) throw new Error('Incomplete profile database. It was not overwritten.');
        return undefined;
      }
      const entries = (table: ProfileTable) => records.get(table)!;
      const values = (table: ProfileTable) => entries(table).map(row => row.value);
      const data = Object.fromEntries(entries('settings').map(row => [row.id, row.value])) as unknown as AppData;
      for (const table of arrays) Object.defineProperty(data, table, { value: values(table), writable: true, enumerable: true, configurable: true });
      if (data.docfoo) Object.assign(data.docfoo, { queries: values('docfoo_queries'), studyDocuments: values('study_documents') });
      if (data.composio) Object.assign(data.composio, { grants: values('composio_grants'), audit: values('composio_audit') });
      data.botHandles = Object.fromEntries(entries('bot_handles').map(row => [row.id, row.value])) as AppData['botHandles'];
      data.botIdentities = Object.fromEntries(entries('bot_identities').map(row => [row.id, row.value])) as AppData['botIdentities'];
      if (data.version !== 1 || !Array.isArray(data.bots) || !data.bots.length) throw new Error('Invalid profile database contents. It was not overwritten.');
      this.snapshotSummaries = includeSummaries && Number(this.db.prepare('PRAGMA user_version').get()!.user_version) >= 2 ? allMemorySummaries(this.db,summaryMaxBytes) : [];
      return data;
    } finally { this.db.exec('ROLLBACK'); }
  }
  commit(changes: ProfileChanges, expectedRevision: number, legacyPending = false): number {
    if (this.readOnly) throw new Error('Cannot write a read-only profile.');
    const put = changes.put.map(row => ({ ...row, json: JSON.stringify(row.value) }));
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const revision = this.revision;
      if (revision !== expectedRevision) throw new Error('The profile changed in another writer. Restart PiKins before making more changes.');
      for (const row of changes.remove) {
        this.checkTable(row.table); this.db.prepare(`DELETE FROM ${row.table} WHERE id=?`).run(row.id);
        if (row.table === 'bots') this.db.prepare('DELETE FROM memory_summaries WHERE bot_id=?').run(row.id);
      }
      for (const row of put) {
        this.checkTable(row.table);
        if (row.json === undefined) throw new Error('Cannot persist an undefined profile record.');
        this.db.prepare(`INSERT INTO ${row.table}(id,ordinal,value) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET ordinal=excluded.ordinal,value=excluded.value`).run(row.id, row.ordinal, row.json);
      }
      if (changes.summaries?.length) insertMemorySummaries(this.db, changes.summaries);
      this.db.prepare('INSERT INTO profile_state(id,revision,legacy_pending) VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision').run(revision + 1, legacyPending ? 1 : 0);
      this.db.exec('COMMIT'); return revision + 1;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  summaries(botId: string, query: SummaryQuery): unknown { return queryMemorySummaries(this.db, botId, query); }
  private checkTable(table: string): void { if (!(PROFILE_TABLES as readonly string[]).includes(table)) throw new Error('Invalid profile table.'); }
  close(): void { if(!this.closed){this.db.close();this.closed=true;} }
}

export function readProfileWithSummaries(file: string, summaryMaxBytes = BACKUP_MAX_BYTES): { data: AppData; summaries: MemorySummary[] } {
  const db = new ProfileDatabase(file, true);
  try { const data = db.load(true,summaryMaxBytes); if (!data) throw new Error('Profile database has not been initialized.'); return { data, summaries: db.snapshotSummaries }; }
  finally { db.close(); }
}

export function readProfileDatabase(file: string): AppData {
  const db = new ProfileDatabase(file, true);
  try { const data = db.load(); if (!data) throw new Error('Profile database has not been initialized.'); return data; }
  finally { db.close(); }
}
