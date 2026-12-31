import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createWrangler, jsonOutput, secretVersion, uploadedVersion } from '../operator/commands.mjs';

function processStub(callback) {
  return (command, args, options) => {
    const child = new EventEmitter();
    child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough(); child.pid = 123; child.exitCode = null;
    let input = '';
    child.stdin.on('data', bytes => { input += bytes; });
    child.stdin.on('finish', () => queueMicrotask(() => callback({ command, args, options, child, input })));
    return child;
  };
}

test('Wrangler invocation uses no shell/secret args, strips provider environment and pipes credentials only to stdin', async () => {
  const run = createWrangler({ env: { API_KEY: 'private-value', INFERX_API_KEY: 'inferx-value', CLOUDFLARE_API_TOKEN: 'cf-auth', WRANGLER_OUTPUT_FILE_PATH: 'old-location' }, spawnProcess: processStub(({ args, options, child, input }) => {
    assert.deepEqual(args.slice(1), ['versions', 'secret', 'bulk']);
    assert.equal(options.shell, undefined); assert.equal(options.env.API_KEY, undefined); assert.equal(options.env.INFERX_API_KEY, undefined);
    assert.equal(options.env.CLOUDFLARE_API_TOKEN, 'cf-auth'); assert.equal(options.env.WRANGLER_OUTPUT_FILE_PATH, undefined);
    assert.equal(input, 'private-stdin'); assert.deepEqual(options.stdio, ['pipe', 'pipe', 'pipe']);
    child.stdout.write('Created version 11111111-1111-4111-8111-111111111111 with 2 secrets created.'); child.exitCode = 0; child.emit('close', 0);
  }) });
  const result = await run(['versions', 'secret', 'bulk'], { input: 'private-stdin' });
  assert.equal(secretVersion(result.stdout), '11111111-1111-4111-8111-111111111111');
});

test('Wrangler CLI failures retain useful diagnostics but redact provider/header secrets', async () => {
  const run = createWrangler({ env: { API_KEY: 'private-value' }, spawnProcess: processStub(({ child }) => {
    child.stderr.write('Cloudflare access denied: private-value private-header Bearer unknown-token'); child.exitCode = 1; child.emit('close', 1);
  }) });
  await assert.rejects(run(['versions', 'upload'], { secrets: ['private-header'] }), error => {
    assert.match(error.message, /access denied/);
    for (const secret of ['private-value', 'private-header', 'unknown-token']) assert.ok(!error.message.includes(secret));
    return true;
  });
});

test('timed-out deployment waits for process termination before returning control for recovery', async () => {
  let child, stopped = false, closed = false;
  const finishKill = () => { stopped = true; setTimeout(() => { closed = true; child.exitCode = 1; child.emit('close', 1); }, 20); };
  const run = createWrangler({ spawnProcess: (command, ...args) => {
    if (command === 'taskkill') { finishKill(); return new EventEmitter(); }
    child = processStub(({ child }) => { child.kill = finishKill; })(command, ...args);
    return child;
  } });
  await assert.rejects(run(['versions', 'deploy'], { timeout: 10 }), error => {
    assert.match(error.message, /timed out/); assert.equal(error.remoteStateUncertain, false);
    assert.equal(stopped, true); assert.equal(closed, true); return true;
  });
});

test('Wrangler start failures and malformed output are actionable and do not echo raw content', async () => {
  const run = createWrangler({ spawnProcess() { throw new Error('internal diagnostics'); } });
  await assert.rejects(run([]), /Could not start Wrangler/);
  assert.throws(() => jsonOutput('internal secret'), /invalid JSON/);
  assert.throws(() => secretVersion('unexpected output'), /No activation/);
  const root = await mkdtemp(path.join(tmpdir(), 'pikins-operator-output-'));
  try {
    const file = path.join(root, 'output.jsonl');
    await writeFile(file, JSON.stringify({ type: 'version-upload', version_id: '11111111-1111-4111-8111-111111111111' }) + '\n');
    assert.equal(await uploadedVersion(file), '11111111-1111-4111-8111-111111111111');
    await writeFile(file, 'private failure'); await assert.rejects(uploadedVersion(file), /No activation/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('Windows launcher is location-independent and pauses on startup failure', async () => {
  const launcher = await readFile(new URL('../model-selector.bat', import.meta.url), 'utf8');
  assert.match(launcher, /cd \/d "%~dp0"/); assert.match(launcher, /node operator\\server.mjs/); assert.match(launcher, /:failed[\s\S]*pause/);
  assert.ok(!launcher.includes('UPSTREAM_API_KEY='));
});
