import { BrowserWindow } from 'electron';
import { mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { Engine } from '../agents/engine.js';
import { Store, createBot } from '../storage/store.js';
import { PROFILE_DATABASE, readProfileDatabase } from '../storage/profile-database.js';

export async function restoreLifecycleSmoke(win: BrowserWindow, root: string): Promise<void> {
  const directory = path.join(root, 'restore-lifecycle-fixture');
  mkdirSync(directory, { recursive: true });
  const old = new Store(directory);
  await old.transaction(() => { old.bot(old.data.activeBotId).instructions = 'PRE_RESTORE_PROFILE'; });
  const engine = new Engine(old, win, directory, path.join(directory, 'docfoo-home'));
  let reopened: Store | undefined;
  try {
    await engine.shutdownForRestore();
    const restored = structuredClone(old.data), restoredChief = createBot('Restored Chief', '#54bfae', 'chief');
    restoredChief.instructions = 'RESTORED_PROFILE';
    restored.bots = [restoredChief, ...restored.bots.filter(bot => bot.id === 'builtin-docfoo')];
    restored.activeBotId = restoredChief.id;
    for (const suffix of ['', '-wal', '-shm']) rmSync(path.join(directory, PROFILE_DATABASE + suffix), { force: true });
    writeFileSync(path.join(directory, 'pikins.json'), JSON.stringify(restored), { mode: 0o600 });
    reopened = new Store(directory);
    const installed = readFileSync(reopened.file);
    await engine.dispose(); await old.save();
    if (!readFileSync(reopened.file).equals(installed)) throw new Error('Old cleanup overwrote the restored profile.');
    const saved = readProfileDatabase(reopened.file);
    if (saved.activeBotId !== restoredChief.id || saved.bots.find(bot => bot.id === restoredChief.id)?.instructions !== 'RESTORED_PROFILE') throw new Error('Restart did not load the restored profile.');
  } finally { await engine.dispose(); await old.close(); await reopened?.close(); rmSync(directory, { recursive: true, force: true }); }
}
