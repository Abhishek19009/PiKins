import { spawn, execFile } from 'node:child_process';

const args = process.argv.slice(2), option = args.find(arg => arg.startsWith('--seconds='));
const seconds = option ? Number(option.slice(10)) : 60;
const files = args.filter(arg => !arg.startsWith('--seconds='));
if (!Number.isFinite(seconds) || seconds < 1 || !files.length) throw new Error('Usage: node scripts/test-batch.mjs [--seconds=60] tests/file.test.mjs ...');
const child = spawn(process.execPath, ['--test', '--test-concurrency=2', '--test-timeout=60000', ...files], { stdio: 'inherit', detached: process.platform !== 'win32' });
let timedOut = false, completed = false;
const stop = () => {
  if(completed||!child.pid)return;
  if(process.platform==='win32')execFile('taskkill.exe',['/PID',String(child.pid),'/T','/F'],error=>{if(error&&!completed)console.error(error.message);});
  else {try{process.kill(-child.pid,'SIGKILL');}catch{}}
};
process.once('SIGINT',()=>{process.exitCode=130;stop();});
process.once('SIGTERM',()=>{process.exitCode=143;stop();});
const timer = setTimeout(() => {
  timedOut = true; console.error(`Test batch exceeded ${seconds}s; stopping process tree ${child.pid}.`);stop();
}, seconds * 1000);
child.on('error', error => { clearTimeout(timer); console.error(error.message); process.exitCode = 1; });
child.on('exit', code => { completed=true;clearTimeout(timer);process.exitCode=timedOut?124:process.exitCode??code??1; });
