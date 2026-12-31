import { mkdir, readFile, writeFile, rename, rm, open } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { configurationForModel } from '../configure.mjs';
import { BASE_URL, MODEL_ID } from '../identity.mjs';
import { configString, makeRedactor } from './common.mjs';
import { createWrangler, jsonOutput, secretVersion, uploadedVersion, UUID } from './commands.mjs';
import { preflight } from './preflight.mjs';

const directory = fileURLToPath(new URL('..', import.meta.url));
const variableNames = ['UPSTREAM_BASE_URL', 'UPSTREAM_MODEL', 'UPSTREAM_SESSION_HEADER', 'MODEL_METADATA', 'REQUESTS_PER_IP_MINUTE', 'CONCURRENT_PER_IP', 'CONCURRENT_PER_ISOLATE', 'MAX_REQUEST_BYTES', 'MAX_OUTPUT_TOKENS', 'REQUEST_TIMEOUT_MS'];
export const variables = config => Object.fromEntries(variableNames.map(name => [name, configString(config, name)]));

export async function deploymentLock(root, id) {
  const file = path.join(root, '.wrangler', 'model-switch.lock');
  await mkdir(path.dirname(file), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const handle = await open(file, 'wx', 0o600);
      try { await handle.writeFile(JSON.stringify({ pid: process.pid, id })); } finally { await handle.close(); }
      return async () => {
        try { if (JSON.parse(await readFile(file, 'utf8')).id === id) await rm(file); } catch {  }
      };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      let owner;
      try { owner = JSON.parse(await readFile(file, 'utf8')); } catch { throw new Error('Another model switch is starting. Retry shortly.'); }
      let alive = true;
      try { process.kill(owner.pid, 0); } catch (failure) { if (failure.code === 'ESRCH') alive = false; }
      if (alive) throw new Error('Another model-switching panel is updating this Worker. Wait for it to finish.');
      await rm(file, { force: true });
    }
  }
  throw new Error('Could not acquire the model-switch lock.');
}

export async function verifyPublic(vars, { request = fetch, baseUrl = BASE_URL, pause = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  const expected = JSON.parse(vars.MODEL_METADATA);
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const signal = AbortSignal.timeout(15_000);
      const health = await request(`${baseUrl.replace(/\/v1$/, '')}/health`, { signal, redirect: 'error' });
      const good = health.ok && (await health.json()).ok === true;
      const response = await request(`${baseUrl}/models?operator-check=${randomUUID()}`, { signal, redirect: 'error' });
      const model = response.ok ? (await response.json()).data?.find(model => model.id === MODEL_ID) : undefined;
      if (good && model && model.reasoning === expected.reasoning && JSON.stringify(model.input) === JSON.stringify(expected.input) && JSON.stringify(model.compat) === JSON.stringify(expected.compat)) return;
    } catch {  }
    if (attempt < 3) await pause(2000);
  }
  throw new Error('The deployed Worker did not pass its public health/capability check.');
}

export function createSwitcher({ catalogue, root = directory, run = createWrangler(), check = preflight, verify = verifyPublic, env = process.env } = {}) {
  const configFile = path.join(root, 'wrangler.toml');
  let job, completion = Promise.resolve(), blocked = false;
  const redact = makeRedactor(env);
  async function current() {
    const config = await readFile(configFile, 'utf8');
    return { providerModel: configString(config, 'UPSTREAM_MODEL'), endpoint: configString(config, 'UPSTREAM_BASE_URL'), publicUrl: BASE_URL };
  }
  const snapshot = () => job ? structuredClone(job) : null;
  const state = () => ({ busy: job?.status === 'running', job: snapshot() });
  async function execute(record, key) {
    let release, stagedDirectory, before, activationAttempted = false, candidateId, candidateConfig, connection, terminal = 'error';
    let clean = redact;
    const log = text => { record.step = clean(text); record.messages.push({ time: Date.now(), text: record.step }); };
    const command = (args, options = {}) => run([...args, '--config', stagedDirectory ? path.join(stagedDirectory, 'wrangler.toml') : configFile], { ...options, secrets: connection ? [connection.key, ...Object.values(connection.headers)] : [] });
    const active = async () => {
      const data = jsonOutput((await command(['deployments', 'status', '--json'])).stdout);
      const versions = data.versions;
      if (!Array.isArray(versions) || versions.length !== 1 || versions[0].percentage !== 100 || !UUID.test(versions[0].version_id)) throw new Error('This panel requires one Worker version at 100% traffic. Finish any split rollout in Cloudflare first.');
      return versions[0].version_id;
    };
    const view = async id => jsonOutput((await command(['versions', 'view', id, '--json'])).stdout);
    try {
      release = await deploymentLock(root, record.id);
      log('Checking Cloudflare access and the current deployment…');
      before = await active(); record.previousVersion = before;
      const original = await readFile(configFile, 'utf8');
      connection = await catalogue.connection(key);
      clean = makeRedactor(env, [connection.key, ...Object.values(connection.headers)]);
      candidateConfig = configurationForModel(original, connection.model.provider, connection.model);
      const vars = variables(candidateConfig);
      log('Running a small live model check through the candidate gateway…');
      record.preflight = await check(connection, vars, { env });
      log('Live model check passed. Uploading an inactive Worker version…');
      if (await readFile(configFile, 'utf8') !== original) throw new Error('wrangler.toml changed while testing. Nothing was activated; refresh and retry.');
      stagedDirectory = path.join(root, '.wrangler', `model-switch-${record.id}`);
      await mkdir(stagedDirectory, { recursive: true });
      const staged = candidateConfig.replace(/^main\s*=.*$/m, () => `main = ${JSON.stringify(path.join(root, 'worker.mjs').replaceAll('\\', '/'))}`);
      await writeFile(path.join(stagedDirectory, 'wrangler.toml'), staged);
      const outputFile = path.join(stagedDirectory, 'upload.jsonl'), tag = `cosmic-${record.id}`;
      await command(['versions', 'upload', '--tag', tag, '--message', 'PiKins model selector: staged configuration'], { outputFile });
      const uploaded = await uploadedVersion(outputFile), baseVersion = await view(uploaded);
      if (baseVersion.annotations?.['workers/tag'] !== tag) throw new Error('Cloudflare did not preserve the candidate version tag. No activation was requested.');
      log('Staging the matching provider credentials (never written to disk)…');
      const secretOutput = await command(['versions', 'secret', 'bulk', '--tag', tag, '--message', 'PiKins model selector: staged credentials'], {
        input: JSON.stringify({ UPSTREAM_API_KEY: connection.key, UPSTREAM_EXTRA_HEADERS: JSON.stringify(connection.headers) }),
      });
      candidateId = secretVersion(secretOutput.stdout);
      const candidate = await view(candidateId), bindings = new Map(candidate.resources?.bindings?.map(binding => [binding.name, binding]) ?? []);
      if (!baseVersion.resources?.script?.etag || candidate.id !== candidateId || candidate.annotations?.['workers/tag'] !== tag || candidate.resources?.script?.etag !== baseVersion.resources?.script?.etag || variableNames.some(name => bindings.get(name)?.text !== vars[name]) || bindings.get('UPSTREAM_API_KEY')?.type !== 'secret_text' || bindings.get('UPSTREAM_EXTRA_HEADERS')?.type !== 'secret_text') {
        throw new Error('Staged code/settings did not match the candidate. Another operator may have uploaded a version. No activation was requested.');
      }
      if (await active() !== before || await readFile(configFile, 'utf8') !== original) throw new Error('The deployment or local configuration changed during staging. No activation was requested.');
      log('Activating the tested version…');
      activationAttempted = true;
      await command(['versions', 'deploy', `${candidateId}@100`, '--yes', '--message', 'PiKins model selector: activate tested model']);
      if (await active() !== candidateId) throw new Error('Cloudflare did not confirm the selected version as active.');
      log('Verifying the public Worker…');
      await verify(vars);
      if (await active() !== candidateId) throw new Error('Production changed during verification. Refusing to save a different deployment locally.');
      if (await readFile(configFile, 'utf8') !== original) throw new Error('Local configuration changed before save. Refusing to overwrite it.');
      const temporary = path.join(root, `.wrangler-model-${record.id}.tmp`);
      try { await writeFile(temporary, candidateConfig); await rename(temporary, configFile); } finally { await rm(temporary, { force: true }); }
      record.version = candidateId;
      log(`Updated successfully: ${connection.model.provider}/${connection.model.id}`);
      terminal = 'done';
    } catch (error) {
      let outcome = 'Production was not changed.';
      if (error?.remoteStateUncertain) {
        blocked = true;
        outcome = 'WARNING: Wrangler process termination is unconfirmed. Updates in this panel are blocked. Check running processes and Cloudflare production state before restarting the panel.';
      } else if (activationAttempted) {
        try {
          const actual = await active();
          if (actual === candidateId) {
            log('The activation/verification failed. Restoring the previous Worker version…');
            await command(['rollback', before, '--yes', '--message', 'PiKins model selector: automatic rollback']);
            if (await active() !== before) throw new Error('Could not confirm rollback.');
            outcome = 'The previous production version was restored.';
          } else if (actual !== before) outcome = 'A different version is active. It was not overwritten. Check Cloudflare before retrying.';
          else outcome = 'The previous production version is still active.';
        } catch (rollbackError) {
          blocked = true;
          outcome = `WARNING: Could not confirm/restore production state. Check Cloudflare immediately before restarting this panel. ${clean(rollbackError.message)}`;
        }
      }
      record.error = clean(`${error?.message ?? 'Unexpected update failure.'}\n\n${outcome}`); log(record.error);
    } finally {
      if (stagedDirectory) await rm(stagedDirectory, { recursive: true, force: true }).catch(() => {});
      await release?.().catch(() => {});
      record.finishedAt = Date.now(); record.status = terminal;
    }
  }
  return {
    state, current,
    start(key) {
      if (blocked) throw new Error('Updates are blocked after an uncertain deployment. Check Cloudflare/running processes, then restart this panel.');
      if (job?.status === 'running') throw new Error('A model update is already running.');
      if (typeof key !== 'string' || !key || key.length > 4096) throw new Error('Select a model first.');
      job = { id: randomUUID(), modelKey: key, status: 'running', step: 'Starting…', messages: [], startedAt: Date.now() };
      completion = execute(job, key);
      return snapshot();
    },
    wait: () => completion,
  };
}
