import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

export function provisionKey({ variable = 'OPENCODE_API_KEY', key = process.env[variable], run = spawnSync } = {}) {
  if (typeof variable !== 'string' || !/^[A-Z][A-Z0-9_]*$/.test(variable)) throw new Error('Provide an environment variable name, not an API key.');
  const secret = typeof key === 'string' ? key.trim() : '';
  if (!secret || /[\r\n]/.test(secret)) throw new Error(`Set a valid ${variable} in this terminal environment first. Do not paste it into chat or commit it.`);
  const env = { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false', WRANGLER_LOG: 'error' };
  for (const name of ['OPENCODE_API_KEY', 'INFERX_API_KEY', variable]) delete env[name];
  let result;
  try { result = run(process.execPath, [fileURLToPath(new URL('./node_modules/wrangler/bin/wrangler.js', import.meta.url)), 'secret', 'put', 'UPSTREAM_API_KEY'], {
    cwd: fileURLToPath(new URL('.', import.meta.url)), env,
    input: `${secret}\n`, stdio: ['pipe', 'pipe', 'pipe'], encoding: 'utf8',
    timeout: 90_000, maxBuffer: 1_048_576, windowsHide: true,
  }); } catch {  }
  if (!result || result.error || result.status !== 0) throw new Error('Cloudflare secret upload failed. Check Wrangler login, account access and Worker deployment, then retry. No secret or CLI output has been displayed.');
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const variable = process.argv[2];
    if (!variable) throw new Error('Usage: npm run secret:from-env -- <API_KEY_ENVIRONMENT_VARIABLE_NAME>. Pass the variable name, not the key.');
    provisionKey({ variable });
    console.log(`Uploaded ${variable} to the Worker as UPSTREAM_API_KEY. Key was not displayed or written to the repository.`);
  }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
