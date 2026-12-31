import { existsSync, lstatSync, mkdirSync, openSync, closeSync, fsyncSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { validBotId } from './backup-content.js';
import { PROFILE_DATABASE } from '../storage/profile-database.js';

const JOURNAL = '.koofr-restore.json';
const WORK = '.koofr-restore-work';
const LEGACY_TARGETS = ['pikins.json', 'sessions', 'skills', 'chat-images', 'pi/models.json', 'koofr-recovery'] as const;
const REPLAY_TARGETS = [...LEGACY_TARGETS, 'docfoo-replays'] as const;
const JSON_TARGETS = [...REPLAY_TARGETS, 'chat-files'] as const;
const SIDECARS = [`${PROFILE_DATABASE}-wal`, `${PROFILE_DATABASE}-shm`] as const;
const TARGETS = [...JSON_TARGETS, PROFILE_DATABASE, ...SIDECARS] as const;
interface Journal { version: 1; id: string; phase: 'swapping' | 'committed'; items: Array<{ relative: string; existed: boolean }>; browserIds: string[]; }
function syncDirectory(dir:string):void {
  let fd:number|undefined;try{fd=openSync(dir,'r');fsyncSync(fd);}catch{}finally{if(fd!==undefined)closeSync(fd);}
}
export function atomicJson(file: string, value: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    const fd = openSync(temp, 'wx', 0o600);
    try { writeFileSync(fd, JSON.stringify(value, null, 2) + '\n'); fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(temp, file);syncDirectory(path.dirname(file));
  } finally { rmSync(temp, { force: true }); }
}
function readJournal(root: string): Journal | undefined {
  const file = path.join(root, JOURNAL); if (!existsSync(file)) return;
  if (lstatSync(file).isSymbolicLink() || lstatSync(file).size > 1024 * 1024) throw new Error('Unsafe restore recovery journal.');
  const j = JSON.parse(readFileSync(file, 'utf8')) as Journal;
  const targets = Array.isArray(j?.items) && j.items.length === LEGACY_TARGETS.length ? LEGACY_TARGETS : Array.isArray(j?.items) && j.items.length === REPLAY_TARGETS.length ? REPLAY_TARGETS : Array.isArray(j?.items) && j.items.length === JSON_TARGETS.length ? JSON_TARGETS : TARGETS;
  if (!j || j.version !== 1 || !/^[a-f0-9-]{36}$/.test(j.id) || !['swapping', 'committed'].includes(j.phase) || !Array.isArray(j.items) || j.items.length !== targets.length || j.items.some((item, i) => item.relative !== targets[i] || typeof item.existed !== 'boolean') || !Array.isArray(j.browserIds) || j.browserIds.some(id => !validBotId(id))) throw new Error('Invalid restore recovery journal; current data was not overwritten.');
  return j;
}
function transactionRoot(root: string, j: Journal): string {
  const work = path.join(root, WORK), dir = path.join(work, j.id);
  for (const p of [work, dir]) if (existsSync(p) && lstatSync(p).isSymbolicLink()) throw new Error('Restore transaction cannot follow a link.');
  return dir;
}
function rollback(root: string, j: Journal): void {
  const transaction = transactionRoot(root, j);
  for (const item of [...j.items].reverse()) {
    const live = path.join(root, item.relative), old = path.join(transaction, 'old', item.relative);
    if (existsSync(old)) {
      rmSync(live, { recursive: true, force: true }); mkdirSync(path.dirname(live), { recursive: true }); renameSync(old, live);
    } else if (!item.existed) rmSync(live, { recursive: true, force: true });
  }
  rmSync(path.join(root, JOURNAL), { force: true }); rmSync(transaction, { recursive: true, force: true });
}
export function recoverRestore(root: string): boolean {
  const journal = readJournal(root); if (!journal) return false;
  if (journal.phase === 'swapping') { rollback(root, journal); return false; }
  return true;
}

export function installRestore(root: string, next: string, recovery: string, browserIds: string[], afterMove?: (relative: string) => void): void {
  if (readJournal(root)) throw new Error('A previous restore must be recovered before starting another.');
  const journal: Journal = { version: 1, id: randomUUID(), phase: 'swapping', items: TARGETS.map(relative => ({ relative, existed: existsSync(path.join(root, relative)) })), browserIds: [...new Set(browserIds)].filter(validBotId) };
  const transaction = transactionRoot(root, journal); mkdirSync(transaction, { recursive: true, mode: 0o700 });
  try {
    for (const relative of TARGETS) {
      const source = relative === 'koofr-recovery' ? recovery : path.join(next, relative), live = path.join(root, relative);
      const optional = (SIDECARS as readonly string[]).includes(relative);
      if ((!optional && !existsSync(source)) || existsSync(source) && lstatSync(source).isSymbolicLink() || existsSync(live) && lstatSync(live).isSymbolicLink()) throw new Error('Restore target is missing or linked.');
    }
    if (existsSync(path.join(root, 'pi')) && lstatSync(path.join(root, 'pi')).isSymbolicLink()) throw new Error('Restore cannot follow a linked provider directory.');
    atomicJson(path.join(root, JOURNAL), journal);
  } catch(error) { rmSync(transaction,{recursive:true,force:true});throw error; }
  try {
    for (const relative of TARGETS) {
      const live = path.join(root, relative), old = path.join(transaction, 'old', relative), source = relative === 'koofr-recovery' ? recovery : path.join(next, relative);
      mkdirSync(path.dirname(live), { recursive: true, mode: 0o700 }); mkdirSync(path.dirname(old), { recursive: true, mode: 0o700 });
      if (existsSync(live)) renameSync(live, old);
      if (existsSync(source)) renameSync(source, live);syncDirectory(path.dirname(live));syncDirectory(path.dirname(old));afterMove?.(relative);
    }
    journal.phase = 'committed'; atomicJson(path.join(root, JOURNAL), journal);
  } catch (error) { rollback(root, { ...journal, phase: 'swapping' }); throw error; }
}

export async function finishRestore(root: string, clearBrowser: (id: string) => Promise<void>): Promise<void> {
  const journal = readJournal(root); if (!journal) return;
  if (journal.phase !== 'committed') throw new Error('Recover the incomplete restore first.');
  for (const id of journal.browserIds) await clearBrowser(id);
  rmSync(transactionRoot(root, journal), { recursive: true, force: true }); rmSync(path.join(root, JOURNAL), { force: true });
}
