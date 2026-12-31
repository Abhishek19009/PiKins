import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { ProfileDatabase, PROFILE_DATABASE, profileRows } from '../dist/main/storage/profile-database.js';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { installDocfoo } from '../dist/main/docfoo/docfoo-installer.js';
import { runDocfooProcess } from '../dist/main/docfoo/docfoo.js';

if (process.platform !== 'win32') throw new Error('This managed update is for Windows x64.');
function requireClosed() {
  const command = "@(Get-CimInstance Win32_Process | Where-Object { ($_.Name -eq 'PiKins.exe' -or ($_.Name -eq 'electron.exe' -and $_.CommandLine -match 'PiKins')) -and $_.CommandLine -notmatch '--type=' }).Count";
  const count = Number(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { encoding: 'utf8', windowsHide: true }).trim());
  if (!Number.isFinite(count) || count > 0) throw new Error('Close PiKins before updating its managed document reader.');
}
requireClosed();
const root = path.join(process.env.APPDATA, 'PiKins'), sqlite = existsSync(path.join(root, PROFILE_DATABASE)), file = path.join(root, sqlite ? PROFILE_DATABASE : 'pikins.json');
let data, revision;
if (sqlite) { const db = new ProfileDatabase(file); try { data = db.load(); revision = db.revision; } finally { db.close(); } }
else data = JSON.parse(readFileSync(file, 'utf8'));
if (data?.version !== 1 || !data.docfoo) throw new Error('Unsupported PiKins app data.');
const original = JSON.stringify(data);
const library = path.join(os.homedir(), '.docfoo'), signal = AbortSignal.timeout(900000); let last = '';
const result = await installDocfoo({
  directory: path.join(root, 'plugins', 'docfoo'), signal,
  progress: value => { const text = `${value.phase}${value.percent === undefined ? '' : ` ${Math.floor(value.percent / 10) * 10}%`}`; if (text !== last) { last = text; console.log(`DocFoo update: ${text}`); } },
  setup: async (executable, setupSignal, progress) => {
    const status = await runDocfooProcess({ executable, library, managed: true }, ['setup'], { signal: setupSignal, command: 'setup', progress });
    if (status.ready !== true) throw new Error(`Document reader setup is incomplete: ${JSON.stringify(status.missing ?? [])}`);
  },
});
requireClosed();
if (!sqlite && JSON.stringify(JSON.parse(readFileSync(file, 'utf8'))) !== original) throw new Error(`App data changed during installation; the verified reader is at ${result.executable}, but configuration was not overwritten.`);
const backup = sqlite ? path.join(root,`pikins.before-docfoo-${result.version}-${Date.now()}.json`) : `${file}.before-docfoo-${result.version}-${Date.now()}.bak`; writeFileSync(backup, original, { flag: 'wx', mode: 0o600 });
data.docfoo.executable = result.executable;
data.docfoo.install = { status: 'installed', phase: 'ready', message: 'DocFoo is installed and ready.', version: result.version, archiveSha256: result.archiveSha256 };
if (sqlite) {
  const db = new ProfileDatabase(file);
  try { db.commit({ put: profileRows(data).filter(row => row.table === 'settings' && row.id === 'docfoo'), remove: [] }, revision); }
  finally { db.close(); }
} else {
  const temporary = `${file}.${randomUUID()}.tmp`; writeFileSync(temporary, `${JSON.stringify(data, null, 2)}\n`, { flag: 'wx', mode: 0o600 }); renameSync(temporary, file);
}
console.log(`Installed DocFoo v${result.version}: ${result.executable}`);
console.log(`App data JSON recovery copy: ${backup}`);
if(sqlite)console.log('This is a logical JSON export, not a SQLite file; do not copy it over pikins.sqlite.');
console.log('Documents, graphs, credentials and scan models were preserved. The previous executable was retained for rollback.');
