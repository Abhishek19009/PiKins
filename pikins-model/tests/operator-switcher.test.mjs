import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createSwitcher, deploymentLock, variables, verifyPublic } from '../operator/switcher.mjs';
import { FALLBACK_METADATA, publicModel } from '../metadata.mjs';

const original = await readFile(new URL('../wrangler.toml', import.meta.url), 'utf8');
const key = 'private-operator-key-test';
const model = { id: 'candidate-model', provider: 'candidate', name: 'Candidate', api: 'openai-completions', baseUrl: 'https://upstream.test/v1', input: ['text'], reasoning: false, contextWindow: 32000, maxTokens: 4000, cost: { input: 1, output: 1 } };
async function fixture(work, overrides = () => ({})) {
  const root = await mkdtemp(path.join(tmpdir(), 'pikins-operator-'));
  await writeFile(path.join(root, 'wrangler.toml'), original);
  await writeFile(path.join(root, 'worker.mjs'), 'export default {};');
  const previous = randomUUID(), uploaded = randomUUID(), candidate = randomUUID(), other = randomUUID();
  const state = { active: previous, calls: [], tag: '', candidateBindings: [], etag: 'candidate-code' };
  const catalogue = { connection: async () => ({ model, key, headers: { 'x-tenant': 'private-tenant-test' } }) };
  const run = async (args, options = {}) => {
    state.calls.push({ args, options });
    const config = args[args.indexOf('--config') + 1];
    if (args[0] === 'deployments') return { stdout: JSON.stringify({ versions: [{ version_id: state.active, percentage: 100 }] }) };
    if (args[0] === 'versions' && args[1] === 'upload') {
      state.tag = args[args.indexOf('--tag') + 1];
      const text = await readFile(config, 'utf8');
      assert.ok(!text.includes(key)); assert.ok(!text.includes('private-tenant-test'));
      state.candidateBindings = Object.entries(variables(text)).map(([name, text]) => ({ name, text, type: 'plain_text' }));
      await writeFile(options.outputFile, JSON.stringify({ type: 'version-upload', version_id: uploaded }) + '\n');
      return { stdout: 'Upload complete.' };
    }
    if (args[0] === 'versions' && args[1] === 'secret') {
      assert.equal(state.active, previous, 'Secret staging must not activate new traffic');
      const input = JSON.parse(options.input);
      assert.equal(input.UPSTREAM_API_KEY, key);
      assert.deepEqual(JSON.parse(input.UPSTREAM_EXTRA_HEADERS), { 'x-tenant': 'private-tenant-test' });
      return { stdout: `Success! Created version ${candidate} with 2 secrets created.` };
    }
    if (args[0] === 'versions' && args[1] === 'view') {
      const id = args[2];
      return { stdout: JSON.stringify({ id, annotations: { 'workers/tag': state.tag }, resources: { script: { etag: id === uploaded ? 'candidate-code' : state.etag }, bindings: [...state.candidateBindings, { name: 'UPSTREAM_API_KEY', type: 'secret_text' }, { name: 'UPSTREAM_EXTRA_HEADERS', type: 'secret_text' }] } }) };
    }
    if (args[0] === 'versions' && args[1] === 'deploy') { assert.equal(args[2], `${candidate}@100`); state.active = candidate; return { stdout: 'Activated' }; }
    if (args[0] === 'rollback') { assert.equal(args[1], previous); state.active = previous; return { stdout: 'Rolled back' }; }
    assert.fail(`Unexpected command ${args.join(' ')}`);
  };
  const options = { catalogue, root, run, env: { INFERX_API_KEY: key }, check: async () => ({ inputTokens: 5, outputTokens: 2 }), verify: async () => {} };
  const switcher = createSwitcher({ ...options, ...overrides({ state, run, root, previous, uploaded, candidate, other }) });
  try { await work({ switcher, state, root, previous, uploaded, candidate, other }); }
  finally { await switcher.wait(); await rm(root, { recursive: true, force: true }); }
}
const runJob = async switcher => { switcher.start('candidate/candidate-model'); await switcher.wait(); return switcher.state().job; };

test('successful update tests first, stages matching config+secrets, activates and saves only after verification', () => fixture(async ({ switcher, state, root, candidate }) => {
  const job = await runJob(switcher);
  assert.equal(job.status, 'done', job.error); assert.equal(job.version, candidate); assert.equal(state.active, candidate);
  assert.match(await readFile(path.join(root, 'wrangler.toml'), 'utf8'), /UPSTREAM_MODEL = "candidate-model"/);
  assert.deepEqual(await readdir(path.join(root, '.wrangler')), []);
  assert.ok(!JSON.stringify(job).includes(key)); assert.ok(!JSON.stringify(job).includes('private-tenant-test'));
}));

test('live model failure shows sanitized reason and never uploads or alters production/local config', () => fixture(async ({ switcher, state, root, previous }) => {
  const job = await runJob(switcher);
  assert.equal(job.status, 'error'); assert.match(job.error, /account balance/); assert.ok(!job.error.includes(key));
  assert.equal(state.active, previous); assert.equal(state.calls.length, 1);
  assert.equal(await readFile(path.join(root, 'wrangler.toml'), 'utf8'), original);
}, () => ({ check: async () => { throw new Error(`account balance too low ${key}`); } })));

for (const failure of ['upload', 'secret', 'activation', 'activation-timeout', 'verify']) test(`${failure} failure preserves/restores prior deployment and leaves local config untouched`, () => fixture(async ({ switcher, state, root, previous }) => {
  const job = await runJob(switcher);
  assert.equal(job.status, 'error'); assert.match(job.error, new RegExp(failure));
  assert.equal(state.active, previous); assert.equal(await readFile(path.join(root, 'wrangler.toml'), 'utf8'), original);
  assert.deepEqual(await readdir(path.join(root, '.wrangler')), []);
  const rolledBack = state.calls.some(call => call.args[0] === 'rollback');
  assert.equal(rolledBack, failure === 'activation-timeout' || failure === 'verify');
}, ({ run }) => ({
  run: async (args, options) => {
    const matches = failure === 'upload' && args[1] === 'upload' || failure === 'secret' && args[1] === 'secret' || ['activation', 'activation-timeout'].includes(failure) && args[1] === 'deploy';
    if (matches) { if (failure === 'activation-timeout') await run(args, options); throw new Error(`${failure} failure`); }
    return run(args, options);
  },
  verify: async () => { if (failure === 'verify') throw new Error('verify failure'); },
})));

test('staging mismatch refuses activation and concurrent buttons cannot create a second operation', () => fixture(async ({ switcher, state, previous }) => {
  switcher.start('candidate/candidate-model');
  assert.throws(() => switcher.start('candidate/candidate-model'), /already running/);
  await switcher.wait();
  assert.match(switcher.state().job.error, /Staged code\/settings/);
  assert.equal(state.active, previous);
}, ({ state, run }) => ({ run: async (args, options) => { const result = await run(args, options); if (args[1] === 'upload') state.etag = 'somebody-elses-code'; return result; } })));

test('external production change is never overwritten during staging', () => fixture(async ({ switcher, state, other }) => {
  const job = await runJob(switcher);
  assert.equal(job.status, 'error'); assert.match(job.error, /changed during staging/);
  assert.equal(state.active, other); assert.ok(!state.calls.some(call => call.args[1] === 'deploy' || call.args[0] === 'rollback'));
}, ({ state, run, other }) => ({ run: async (args, options) => { const result = await run(args, options); if (args[1] === 'secret') state.active = other; return result; } })));

test('production changes during verification are not overwritten or saved as the wrong local model', () => fixture(async ({ switcher, state, root, other }) => {
  const job = await runJob(switcher);
  assert.equal(job.status, 'error'); assert.match(job.error, /Production changed during verification/);
  assert.equal(state.active, other); assert.ok(!state.calls.some(call => call.args[0] === 'rollback'));
  assert.equal(await readFile(path.join(root, 'wrangler.toml'), 'utf8'), original);
}, ({ state, other }) => ({ verify: async () => { state.active = other; } })));

test('failed rollback is explicitly actionable and does not claim old production was restored', () => fixture(async ({ switcher }) => {
  const job = await runJob(switcher);
  assert.equal(job.status, 'error'); assert.match(job.error, /WARNING.*Could not confirm\/restore/); assert.match(job.error, /Cloudflare immediately/);
}, ({ run }) => ({ run: (args, options) => { if (args[0] === 'rollback') throw new Error('rollback denied'); return run(args, options); }, verify: async () => { throw new Error('failed health check'); } })));

test('unconfirmed CLI termination blocks further updates and does not race rollback against the old process', () => fixture(async ({ switcher, state }) => {
  const job = await runJob(switcher);
  assert.match(job.error, /termination is unconfirmed/);
  assert.ok(!state.calls.some(call => call.args[0] === 'rollback'));
  assert.throws(() => switcher.start('candidate/candidate-model'), /blocked/);
}, ({ run }) => ({ run: async (args, options) => {
  if (args[1] === 'deploy') throw Object.assign(new Error('Wrangler timed out'), { remoteStateUncertain: true });
  return run(args, options);
} })));

test('local edits made during testing are preserved, not overwritten', () => fixture(async ({ switcher, root, state }) => {
  const job = await runJob(switcher);
  assert.equal(job.status, 'error'); assert.match(job.error, /changed while testing/);
  assert.equal(await readFile(path.join(root, 'wrangler.toml'), 'utf8'), original + '\n# concurrent edit\n');
  assert.equal(state.calls.length, 1);
}, ({ root }) => ({ check: async () => { await writeFile(path.join(root, 'wrangler.toml'), original + '\n# concurrent edit\n'); return {}; } })));

test('cross-process lock rejects an active owner and can be released safely', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'pikins-operator-lock-'));
  try {
    const release = await deploymentLock(root, 'one');
    await assert.rejects(deploymentLock(root, 'two'), /Another model-switching panel/);
    await release(); const again = await deploymentLock(root, 'two'); await again();
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('public verification retries mismatched deployment, then confirms the expected metadata', async () => {
  let calls = 0, waits = 0;
  const vars = { MODEL_METADATA: JSON.stringify(FALLBACK_METADATA) };
  await verifyPublic(vars, { pause: async () => { waits++; }, request: async url => {
    if (url.endsWith('/health')) return Response.json({ ok: true });
    calls++; return Response.json({ data: [publicModel({ ...FALLBACK_METADATA, reasoning: calls > 1 })] });
  } });
  assert.equal(calls, 2); assert.equal(waits, 1);
  await assert.rejects(verifyPublic(vars, { pause: async () => {}, request: async () => Response.json({ ok: false, data: [] }) }), /public health/);
});
