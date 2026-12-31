import { test } from 'node:test';
import assert from 'node:assert/strict';
import { provisionKey } from '../provision-key.mjs';

const fixtureKey = 'fixture-only-not-a-real-key';

test('key provisioning uses piped stdin, never argv, files, or inherited provider environment', () => {
  let invoked = false;
  provisionKey({ key: fixtureKey, run(command, args, options) {
    invoked = true;
    assert.equal(command, process.execPath);
    assert.deepEqual(args.slice(1), ['secret', 'put', 'UPSTREAM_API_KEY']);
    assert.ok(!args.some(value => value.includes(fixtureKey)));
    assert.equal(options.input, `${fixtureKey}\n`);
    assert.equal(options.env.OPENCODE_API_KEY, undefined);
    assert.equal(options.env.INFERX_API_KEY, undefined);
    assert.deepEqual(options.stdio, ['pipe', 'pipe', 'pipe']);
    assert.equal(options.env.CI, '1');
    return { status: 0, stdout: 'CLI output deliberately not displayed' };
  } });
  assert.ok(invoked);
});

test('missing/invalid environment values cannot launch secret provisioning', () => {
  for (const key of ['', '  ', 'first\nsecond', 'first\rsecond', null]) {
    assert.throws(() => provisionKey({ key, run() { assert.fail('CLI should not run'); } }), /valid OPENCODE_API_KEY/);
  }
});

test('InferX credentials can be selected by environment variable name without using OpenCode credentials', () => {
  provisionKey({ variable: 'INFERX_API_KEY', key: fixtureKey, run(_command, args, options) {
    assert.equal(options.input, `${fixtureKey}\n`);
    assert.equal(options.env.INFERX_API_KEY, undefined);
    assert.ok(!args.includes(fixtureKey));
    return { status: 0 };
  } });
  assert.throws(() => provisionKey({ variable: 'INFERX_API_KEY', key: '', run() { assert.fail(); } }), /valid INFERX_API_KEY/);
  assert.throws(() => provisionKey({ variable: 'not a variable name', key: fixtureKey }), /environment variable name/);
});

test('thrown CLI errors are sanitized too', () => {
  assert.throws(() => provisionKey({ key: fixtureKey, run() { throw new Error(fixtureKey); } }), error => {
    assert.ok(!error.message.includes(fixtureKey)); return true;
  });
});

test('CLI failures are sanitized even when diagnostics contain the key', () => {
  assert.throws(() => provisionKey({ key: fixtureKey, run: () => ({ status: 1, stdout: fixtureKey, stderr: fixtureKey, error: new Error(fixtureKey) }) }), error => {
    assert.match(error.message, /Cloudflare secret upload failed/);
    assert.ok(!error.message.includes(fixtureKey));
    return true;
  });
});
