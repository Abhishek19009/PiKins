import { Store as AppStore, createBot } from '../dist/main/storage/store.js';
import { DatabaseSync } from 'node:sqlite';
import { ProfileDatabase, profileRows, rowKey, readProfileDatabase, PROFILE_DATABASE } from '../dist/main/storage/profile-database.js';
import path from 'node:path';
import { existsSync, rmSync, writeFileSync } from 'node:fs';

const stores = new Set();
export class Store extends AppStore {
  constructor(root, options) { super(root, options); stores.add(this); }
}
export { createBot, readProfileDatabase, PROFILE_DATABASE };
export const profileText = file => JSON.stringify(readProfileDatabase(file));
export async function closeStores(root) {
  const directory = path.resolve(root), owned = [...stores].filter(store => path.dirname(store.file) === directory || path.dirname(store.file).startsWith(directory + path.sep));
  await Promise.allSettled(owned.map(store => store.close()));
  for (const store of owned) stores.delete(store);
}
export function failWrites(store, message = 'profile write denied') {
  const db = new DatabaseSync(store.file);
  try { db.exec(`CREATE TRIGGER test_fail_profile BEFORE UPDATE ON profile_state BEGIN SELECT RAISE(ABORT,'${message.replaceAll("'", "''")}'); END;`); }
  finally { db.close(); }
  return () => { const db = new DatabaseSync(store.file); try { db.exec('DROP TRIGGER IF EXISTS test_fail_profile'); } finally { db.close(); } };
}
export function writeProfile(file, data) {
  const db = new ProfileDatabase(file);
  try {
    const rows = profileRows(data), wanted = new Set(rows.map(rowKey));
    db.commit({ put: rows, remove: profileRows(db.load()).filter(row => !wanted.has(rowKey(row))).map(({ table, id }) => ({ table, id })) }, db.revision);
  } finally { db.close(); }
}
export async function legacyProfile(root, data) {
  await closeStores(root);
  for (const suffix of ['', '-wal', '-shm']) rmSync(path.join(root, PROFILE_DATABASE + suffix), { force: true });
  writeFileSync(path.join(root, 'pikins.json'), JSON.stringify(data), { mode: 0o600 });
}
export function blockWrites(file) { return failWrites({file}); }
export function unblockWrites(file) { const db=new DatabaseSync(file);try{db.exec('DROP TRIGGER IF EXISTS test_fail_profile');}finally{db.close();} }
export async function settleProfiles() {
  for(let i=0;i<8;i++){await new Promise(resolve=>setImmediate(resolve));await Promise.all([...stores].filter(store=>!store.isRetired).map(store=>store.flush()));}
}
export async function until(check, timeout = 5000) {
  const end = Date.now() + timeout;
  while (!check()) { if (Date.now() > end) throw new Error('Timed out waiting for asynchronous persistence.'); await new Promise(resolve => setTimeout(resolve, 5)); }
}
