import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const electron = new URL('./fixtures/electron-stub.mjs', import.meta.url).href;
registerHooks({ resolve(specifier, context, next) { return specifier === 'electron' ? { url: electron, shortCircuit: true } : next(specifier, context); } });
const { Engine } = await import('../dist/main/agents/engine.js');
const { Store } = await import('../dist/main/storage/store.js');
const { TrayLifecycle } = await import('../dist/main/app/tray-lifecycle.js');
async function fixture(work) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'pikins-required-shutdown-')), store = new Store(root), engine = new Engine(store, {}, root, path.join(root, 'docfoo-home'));
  try { await work(engine, store); } finally { await engine.dispose(); rmSync(root, { recursive: true, force: true }); }
}
for (const service of ['projectTasks', 'documents', 'marimo', 'docfoo']) test(`Quit blocks a ${service} termination failure, cleans independent services, and retries required work`, () => fixture(async (engine, store) => {
  const counts = new Map();
  for (const name of ['projectTasks', 'documents', 'marimo', 'docfoo']) {
    const shutdown = engine[name].shutdown.bind(engine[name]);
    engine[name].shutdown = async () => { counts.set(name, (counts.get(name) ?? 0) + 1); if (name === service && counts.get(name) === 1) throw new Error(`${name} did not terminate`); await shutdown(); };
  }
  let quits = 0, cleanup = 0; const warnings = [];
  engine.plugins.push({ dispose() { cleanup++; } });
  const tray = new TrayLifecycle({ hide() {}, show() {}, quit() { quits++; }, immediateExit: () => false, blocked: () => undefined, confirm: async () => true, shutdown: () => engine.dispose(), warning: text => warnings.push(text) });
  assert.equal(await tray.requestQuit(), false); assert.equal(quits, 0); assert.equal(cleanup, 1);
  assert.equal(store.isRetired, false); assert.equal(engine.closing, true); assert.match(warnings[0], /could not be verified|failed/);
  for (const name of ['projectTasks', 'documents', 'marimo', 'docfoo']) assert.equal(counts.get(name), 1);
  await assert.rejects(engine.run(store.data.bots[0].id, 'Must not start'), /closing/);
  assert.equal(await tray.requestQuit(), true); assert.equal(quits, 1); assert.equal(counts.get(service), 2); assert.equal(store.isRetired, true);
  await engine.dispose(); assert.equal(counts.get(service), 2);
}));

test('concurrent normal Quit callers share one teardown attempt rather than reporting premature success', () => fixture(async engine => {
  let release, calls = 0; const gate = new Promise(resolve => { release = resolve; });
  const shutdown = engine.projectTasks.shutdown.bind(engine.projectTasks);
  engine.projectTasks.shutdown = async () => { calls++; await gate; await shutdown(); };
  const first = engine.dispose(), second = engine.dispose(); assert.equal(first, second);
  await new Promise(resolve => setImmediate(resolve)); assert.equal(calls, 1); release(); await Promise.all([first, second]);
}));

for (const service of ['projectTasks', 'documents', 'marimo', 'docfoo']) test(`update shutdown also propagates required ${service} failure without closing the live profile`, () => fixture(async (engine, store) => {
  const original = engine[service].shutdown.bind(engine[service]); let calls = 0;
  engine[service].shutdown = async () => { if (++calls === 1) throw new Error(`${service} failed`); return original(); };
  await assert.rejects(engine.shutdownForUpdate(), /Required shutdown failed/); assert.equal(store.isRetired, false);
  await engine.dispose(); assert.equal(calls, 2); assert.equal(store.isRetired, true);
}));
