import { mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

export function acquireSmokeLock(directory = path.join(os.tmpdir(), 'pikins-electron-smoke.lock')) {
  try { mkdirSync(directory, { mode: 0o700 }); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    let owner = 'unknown';
    try { owner = String(JSON.parse(readFileSync(path.join(directory, 'owner.json'), 'utf8')).pid); } catch {  }
    throw new Error(`Electron smoke desktop lock is held by PID ${owner}: ${directory}. Run smoke checks serially. If a runner crashed, remove this directory only after confirming its Node/Electron processes have stopped.`);
  }
  const file = path.join(directory, 'owner.json');
  const owner = JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), id: randomUUID() });
  try { writeFileSync(file, owner, { flag: 'wx', mode: 0o600 }); }
  catch (error) { rmSync(directory, { recursive: true, force: true }); throw error; }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    try { if (readFileSync(file, 'utf8') === owner) rmSync(directory, { recursive: true, force: true }); }
    catch (error) { if (error.code !== 'ENOENT') console.error('Could not release Electron smoke desktop lock:', error.message); }
  };
}
