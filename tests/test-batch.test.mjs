import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';

test('the batch watchdog terminates finished tests that leave timers/process handles alive',()=>{
  const root=mkdtempSync(path.join(os.tmpdir(),'pikins-test-watchdog-'));
  try {
    const file=path.join(root,'hanging.test.mjs');
    writeFileSync(file,"import test from 'node:test'; test('finished',()=>{}); setInterval(()=>{},10000);\n",{mode:0o600});
    const env={...process.env};delete env.NODE_TEST_CONTEXT;
    const result=spawnSync(process.execPath,['scripts/test-batch.mjs','--seconds=1',file],{env,encoding:'utf8',timeout:8000,windowsHide:true});
    assert.equal(result.error,undefined);assert.equal(result.status,124,result.stderr);assert.match(result.stderr,/exceeded 1s; stopping process tree/);
  } finally {rmSync(root,{recursive:true,force:true});}
});
