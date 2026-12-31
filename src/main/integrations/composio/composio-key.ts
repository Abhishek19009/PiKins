import { execFile, execFileSync } from "node:child_process";
export function getComposioEnvironmentKeyAsync(): Promise<string | undefined> {
  if (process.env.COMPOSIO_API_KEY) return Promise.resolve(process.env.COMPOSIO_API_KEY);
  if (process.platform !== 'win32') return Promise.resolve(undefined);
  return new Promise(resolve => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "[Environment]::GetEnvironmentVariable('COMPOSIO_API_KEY','User')"], { encoding: 'utf8', windowsHide: true, timeout: 5000, maxBuffer: 64 * 1024 }, (error, stdout) => resolve(error ? undefined : stdout.trim() || undefined));
  });
}
export function getComposioEnvironmentKey(): string | undefined {
  if (process.env.COMPOSIO_API_KEY) return process.env.COMPOSIO_API_KEY;
  if (process.platform !== "win32") return undefined;
  try {
    const value=execFileSync("powershell.exe",["-NoProfile","-NonInteractive","-Command","[Environment]::GetEnvironmentVariable('COMPOSIO_API_KEY','User')"],{encoding:"utf8",windowsHide:true,timeout:5000,stdio:["ignore","pipe","ignore"]}).trim();
    return value||undefined;
  }catch{return undefined;}
}
