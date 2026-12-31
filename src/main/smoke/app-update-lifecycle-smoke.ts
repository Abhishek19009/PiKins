import { app } from 'electron';
import { Engine } from '../agents/engine.js';

void app.whenReady().then(async () => {
  const calls: string[] = [];
  const asyncCall = (name: string) => async () => { calls.push(name); };
  const fake = {
    hosts: new Map([['fixture', { stop: () => calls.push('host:stop'), runtime: { dispose: asyncCall('runtime:dispose') } }]]),
    store: { bot: () => ({}), transaction: async (change: () => void) => { change(); calls.push('save'); }, close: asyncCall('database:close') },
    rememberSession: () => calls.push('session:save'),
    projectTasks: { shutdown: asyncCall('projects:shutdown') },
    memoryMaintenance: { shutdown: asyncCall('memory:shutdown') },
    shutdownCompactions: asyncCall('compaction:shutdown'),
    documents: { shutdown: asyncCall('documents:shutdown') },
    marimo: { shutdown: asyncCall('marimo:shutdown'), uninstall: () => { throw new Error('Update must not uninstall Marimo.'); } },
    docfoo: { shutdown: asyncCall('docfoo:shutdown') },
    collaboration: { shutdown: () => calls.push('team:shutdown') },
    qna: { shutdown: () => calls.push('qna:shutdown') },
    subagentSetup: { shutdown: () => calls.push('subagents:shutdown') },
    approvals: { shutdown: () => calls.push('approvals:shutdown') },
    browsers: new Map(), plugins: [{ dispose: () => calls.push('plugin:dispose') }], messageCache: new Map(),
    historyReader: { close: asyncCall('history:close') }, pendingReplies: new Map(), archiving: new Map(),
    chiefInbox: { close: () => calls.push('inbox:close') }, changes: { cancel: () => calls.push('updates:cancel') }, disposed: false
  };
  await Engine.prototype.shutdownForUpdate.call(fake as unknown as Engine);
  if (calls[0] !== 'session:save' || calls[1] !== 'save' || !fake.disposed || fake.hosts.size || !calls.includes('compaction:shutdown') || !calls.includes('memory:shutdown') || !calls.includes('projects:shutdown') || !calls.includes('subagents:shutdown') || !calls.includes('marimo:shutdown') || !calls.includes('runtime:dispose') || !calls.includes('updates:cancel') || !calls.includes('history:close')) throw new Error('Update shutdown lost session data or skipped service cleanup.');
  let shutdown = false;
  const failing = { hosts: new Map(), store: { transaction: async () => { throw new Error('Disk full'); } }, disposed: false, documents: { shutdown: () => { shutdown = true; } } };
  try { await Engine.prototype.shutdownForUpdate.call(failing as unknown as Engine); throw new Error('Expected save failure.'); }
  catch (error) { if (!(error instanceof Error) || error.message !== 'Disk full' || failing.disposed || shutdown) throw error; }
  console.log('PIKINS_UPDATE_LIFECYCLE_OK'); app.exit(0);
}).catch(error => { console.error(error instanceof Error ? error.message : 'Update lifecycle failed'); app.exit(1); });
