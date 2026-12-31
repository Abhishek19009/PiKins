import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const cli = process.env.PIKINS_DOCFOO_TEST_CLI;
const sidecar = process.env.PIKINS_DOCFOO_TEST_FAKE_SIDECAR;

test('native CLI executes three simultaneous read-only KG queries with isolated agent directories', { skip: !cli || !sidecar }, async () => {
  assert.match(path.basename(sidecar), /^fake-sidecar(?:\.exe)?$/i, 'Use the CLI test fake, never a real model sidecar.');
  const root = mkdtempSync(path.join(tmpdir(), 'docfoo-native-parallel-'));
  let active = 0, peak = 0;
  const children = new Set();
  const env = Object.fromEntries(['SystemRoot', 'WINDIR', 'PATH', 'TEMP', 'TMP'].flatMap(key => process.env[key] ? [[key, process.env[key]]] : []));
  const run = (args, agent, delay = 0) => new Promise((resolve, reject) => {
    const child = spawn(path.resolve(cli), ['--workspace', root, '--json', '--no-color', ...args], {
      cwd: root, env: { ...env, DOCFOO_SIDECAR_BIN: path.resolve(sidecar), DOCFOO_AGENT_DIR: agent, PI_OFFLINE: '1', FAKE_SIDECAR_DELAY_MS: String(delay) }, shell: false, windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    children.add(child); active++; peak = Math.max(peak, active); let stdout = '', stderr = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('Offline native query timed out.')); }, 20000);
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8'); child.stdout.on('data', text => { stdout += text; }); child.stderr.on('data', text => { stderr += text; });
    child.on('error', reject); child.on('close', code => {
      clearTimeout(timer); children.delete(child); active--;
      try { assert.equal(code, 0, `${args.join(' ')}\n${stderr}\n${stdout}`); const envelope = JSON.parse(stdout); assert.equal(envelope.ok, true, stdout); resolve(envelope); }
      catch (error) { reject(error); }
    });
  });
  try {
    mkdirSync(path.join(root, 'resources/doc'), { recursive: true });
    writeFileSync(path.join(root, 'resources/doc/content.md'), '## Apple facts\n\nApples are a tropical fruit grown in orchards around the world.\n\nMangoes are also tropical fruit, and both appear in many recipes that pair their sweetness with citrus and spice for balance.\n\nOrchards harvest apples in autumn, while mangoes ripen through the warm summer months.\n');
    writeFileSync(path.join(root, 'kg-settings.json'), JSON.stringify({ query: { enableConceptRouting: false } }));
    const indexAgent = path.join(root, 'index-agent'); mkdirSync(indexAgent);
    await run(['kg', '--index', '--model=fake-provider/fake-model', '--reasoning=off'], indexAgent);
    const graph = path.join(root, 'graphs/top-level.sqlite'), before = readFileSync(graph); peak = 0;
    const agents = Array.from({ length: 3 }, (_, i) => { const directory = path.join(root, `query-agent-${i}`); mkdirSync(directory); return directory; });
    const results = await Promise.all(agents.map((agent, i) => run(['kg', `--query=What are apples? Query ${i + 1}`, '--model=fake-provider/fake-model', '--reasoning=off', '--progress'], agent, 200)));
    assert.equal(peak, 3); assert.ok(results.every(result => result.command === 'kg.query' && result.data.scope === '' && typeof result.data.answer_markdown === 'string' && result.data.answer_markdown.includes('Synthesized answer')));
    assert.deepEqual(readFileSync(graph), before, 'Concurrent queries changed the graph database.');
  } finally { for (const child of children) child.kill(); rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});
