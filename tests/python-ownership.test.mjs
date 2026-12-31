import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { startPythonProcess, PythonRuntime } from '../dist/main/runtime/python-runtime.js';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function temporary(work) { const root = mkdtempSync(path.join(os.tmpdir(), 'pikins-python-ownership-')); try { await work(root); } finally { rmSync(root, { recursive: true, force: true }); } }
async function until(predicate, ms = 10000) { const end = Date.now() + ms; while (Date.now() < end) { if (predicate()) return; await delay(20); } throw new Error('Process fixture did not become ready.'); }
function descendants(root) {
  const marker = path.join(root, 'late.txt'), ready = path.join(root, 'ready.txt'), parent = path.join(root, 'parent.txt');
  const grandchild = path.join(root, 'grandchild.cjs'), child = path.join(root, 'child.cjs'), launcher = path.join(root, 'launcher.cjs');
  writeFileSync(grandchild, `require('fs').writeFileSync(${JSON.stringify(ready)},String(process.pid));setTimeout(()=>require('fs').writeFileSync(${JSON.stringify(marker)},'SIDE EFFECT'),2000);`);
  writeFileSync(child, `const p=require('child_process').spawn(process.execPath,[${JSON.stringify(grandchild)}],{detached:true,stdio:'ignore'});p.unref();`);
  writeFileSync(launcher, `const p=require('child_process').spawn(process.execPath,[${JSON.stringify(child)}],{detached:true,stdio:'ignore'});p.unref();require('fs').writeFileSync(${JSON.stringify(parent)},'parent exited');`);
  return { marker, ready, parent, launcher };
}
for (const reason of ['Stop', 'timeout', 'abort']) test(`${reason} owns grandchildren after the original launcher exits and closes its pipes`, { timeout: 20000 }, () => temporary(async root => {
  const fixture = descendants(root), controller = new AbortController();
  const task = startPythonProcess(process.execPath, [fixture.launcher], process.env, { signal: controller.signal, timeoutMs: reason === 'timeout' ? 1500 : 10000 });
  let settled = false; const completed = task.done.then(result => { settled = true; return result; }, error => { settled = true; throw error; });
  void completed.catch(() => {});
  try {
    await until(() => existsSync(fixture.ready) && existsSync(fixture.parent)); await delay(80);
    assert.equal(settled, false, 'Direct-parent exit must not report whole-tree completion');
    if (reason === 'Stop') await task.stop(); else if (reason === 'abort') controller.abort();
    await assert.rejects(completed, reason === 'timeout' ? /timed out/ : /cancelled/);
    await delay(2200); assert.equal(existsSync(fixture.marker), false);
  } finally { await task.stop(); }
}));

test('normal completion waits for a background descendant, preserving its late result', { timeout: 20000 }, () => temporary(async root => {
  const fixture = descendants(root), task = startPythonProcess(process.execPath, [fixture.launcher], process.env, { timeoutMs: 10000 });
  try { const result = await task.done; assert.equal(result.code, 0); assert.equal(readFileSync(fixture.marker, 'utf8'), 'SIDE EFFECT'); }
  finally { await task.stop(); }
}));

test('Python supervisor preserves exact argv, split Unicode output, failure exits and bounded logs', { timeout: 20000 }, async () => {
  const argument = 'spaces "quotes" \\ slash 汉🙂';
  const result = await startPythonProcess(process.execPath, ['-e', 'process.stdout.write(process.argv[1]);process.exitCode=7', argument], process.env, { timeoutMs: 10000 }).done;
  assert.equal(result.code, 7); assert.equal(result.output, argument);
  const split = await startPythonProcess(process.execPath, ['-e', 'const b=Buffer.from("汉🙂");let i=0;const t=setInterval(()=>{if(i===b.length){clearInterval(t);return;}process.stdout.write(b.subarray(i,i+1));i++;},20)'], process.env, { timeoutMs: 10000 }).done;
  assert.equal(split.output, '汉🙂');
});

test('PythonRuntime shutdown propagates failed termination, keeps ownership, blocks reuse and actually retries', () => temporary(async root => {
  const runtime = new PythonRuntime(root); let attempts = 0;
  const task = { done: Promise.resolve({ code: 0, output: '' }), async stop() { if (++attempts === 1) throw new Error('Termination could not be verified'); } };
  runtime.tasks.add(task);
  await assert.rejects(runtime.dispose(), /could not be verified/); assert.equal(runtime.tasks.has(task), true);
  mkdirSync(path.dirname(runtime.executable), { recursive: true }); writeFileSync(runtime.executable, 'fixture');
  assert.throws(() => runtime.start([]), /closing/);
  await runtime.dispose(); assert.equal(attempts, 2); assert.equal(runtime.tasks.size, 0);
}));

const candidates = process.platform === 'win32' ? [['py', ['-3']], ['python', []]] : [['python3', []], ['python', []]];
const interpreter = candidates.find(([command, args]) => spawnSync(command, [...args, '-c', 'import sys;assert sys.version_info>=(3,10)'], { stdio: 'ignore', timeout: 5000 }).status === 0);
test('actual Python descendants cannot write after Stop when their parent already exited', { skip: !interpreter, timeout: 25000 }, () => temporary(async root => {
  const marker = path.join(root, 'late-python.txt'), ready = path.join(root, 'python-ready.txt');
  const child = `import time,pathlib,os\npathlib.Path(${JSON.stringify(ready)}).write_text(str(os.getpid()))\ntime.sleep(2)\npathlib.Path(${JSON.stringify(marker)}).write_text('SIDE EFFECT')`;
  const code = `import subprocess,sys\np=subprocess.Popen([sys.executable,'-c',${JSON.stringify(child)}],stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,creationflags=${process.platform === 'win32' ? '8' : '0'})`;
  const [command, args] = interpreter, task = startPythonProcess(command, [...args, '-c', code], process.env, { timeoutMs: 15000 });
  const completion = assert.rejects(task.done, /cancelled/);
  try { await until(() => existsSync(ready)); await task.stop(); await completion; await delay(2200); assert.equal(existsSync(marker), false); }
  finally { await task.stop(); }
}));
