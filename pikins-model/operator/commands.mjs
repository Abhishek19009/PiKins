import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { makeRedactor } from './common.mjs';

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function jsonOutput(output) {
  try { return JSON.parse(output); } catch { throw new Error('Wrangler returned an invalid JSON response. Check Cloudflare login/access and retry.'); }
}

export function createWrangler({ env = process.env, spawnProcess = spawn } = {}) {
  return async function run(args, { input, outputFile, secrets = [], timeout = 180_000 } = {}) {
    const redact = makeRedactor(env, secrets);
    const childEnv = { ...env, CI: '1', WRANGLER_SEND_METRICS: 'false', WRANGLER_LOG: 'log', WRANGLER_LOG_SANITIZE: 'true', CLOUDFLARE_INCLUDE_PROCESS_ENV: 'false', CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: 'false' };
    for (const name of Object.keys(childEnv)) if (/key|token|secret|password|credential/i.test(name) && !/^(CLOUDFLARE_|CF_)/.test(name)) delete childEnv[name];
    delete childEnv.WRANGLER_OUTPUT_FILE_PATH; delete childEnv.WRANGLER_OUTPUT_FILE_DIRECTORY;
    if (outputFile) childEnv.WRANGLER_OUTPUT_FILE_PATH = outputFile;
    return new Promise((resolve, reject) => {
      let child, stdout = '', stderr = '', settled = false, timer, killTimer, stopReason;
      const finish = (error, unsafe = false) => {
        if (settled) return; settled = true; clearTimeout(timer); clearTimeout(killTimer);
        if (error) reject(Object.assign(new Error(redact(error)), { remoteStateUncertain: unsafe }));
        else resolve({ stdout, stderr });
      };
      const stop = reason => {
        if (stopReason || settled) return; stopReason = reason;
        killTimer = setTimeout(() => finish(`${reason} Could not confirm Wrangler termination. Check Cloudflare manually before another update.`, true), 10_000);
        try {
          if (process.platform === 'win32') {
            const killer = spawnProcess('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
            killer.on('error', () => {});
          } else child.kill('SIGKILL');
        } catch {  }
      };
      try {
        child = spawnProcess(process.execPath, [fileURLToPath(new URL('../node_modules/wrangler/bin/wrangler.js', import.meta.url)), ...args], {
          cwd: fileURLToPath(new URL('..', import.meta.url)), env: childEnv, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
        });
        const capture = (which, bytes) => {
          if (settled || stopReason) return;
          if (which === 'stdout') stdout += bytes.toString(); else stderr += bytes.toString();
          if (stdout.length + stderr.length > 2_097_152) stop('Wrangler produced too much output. Operation stopped; check Cloudflare deployment status before retrying.');
        };
        child.stdout.on('data', bytes => capture('stdout', bytes)); child.stderr.on('data', bytes => capture('stderr', bytes));
        child.on('error', () => finish('Could not start Wrangler. Run npm ci in pikins-model and ensure Node.js 24+ is installed.'));
        child.on('close', code => finish(stopReason || (code === 0 ? undefined : `Wrangler failed (exit ${code}). ${stderr || stdout || 'Check Cloudflare login and network access.'}`)));
        child.stdin.on('error', () => {}); child.stdin.end(input ?? '');
        timer = setTimeout(() => stop('Wrangler timed out. The remote operation may have completed; deployment status will be checked before any rollback.'), timeout);
      } catch { finish('Could not start Wrangler. Check the local installation.'); }
    });
  };
}

export async function uploadedVersion(file) {
  let records;
  try { records = (await readFile(file, 'utf8')).trim().split(/\r?\n/).map(line => JSON.parse(line)); }
  catch { throw new Error('Wrangler did not produce a readable version-upload record. No activation was requested.'); }
  const record = records.findLast(row => row.type === 'version-upload');
  if (!UUID.test(record?.version_id ?? '')) throw new Error('Wrangler did not return a valid uploaded version ID. No activation was requested.');
  return record.version_id;
}

export function secretVersion(output) {
  const id = output.match(/Created version ([0-9a-f-]{36}) with/i)?.[1];
  if (!UUID.test(id ?? '')) throw new Error('Wrangler did not return a valid staged-secret version ID. No activation was requested.');
  return id;
}
