import test from 'node:test';
import assert from 'node:assert/strict';
import { docfooResult } from '../dist/main/docfoo/docfoo.js';
import { docfooTimings, docfooTimingDisplay } from '../dist/shared/docfoo/docfoo-timing.js';
import { docfooOffWarning } from '../dist/main/docfoo/docfoo-connection.js';

const result=(extra={})=>docfooResult({scope:'Docs',answer_markdown:'Answer',model:'provider/model',...extra},'Docs');

test('CLI total and stage timings are preserved; writer latency is not presented as graph lookup time',()=>{
  const value=result({totalSecs:19.128284,timings:[{step:'bm25',secs:.002},{step:'routing',secs:1.723},{step:'evidence',secs:.013},{step:'synthesis',secs:17.38}]});
  assert.equal(value.seconds,19.128284);assert.deepEqual(value.timings.at(-1),{step:'synthesis',seconds:17.38});
  const display=docfooTimingDisplay(value);assert.equal(display.summary,'retrieval 1.75s · writer 17.38s · 19.13s total');
  assert.match(display.detail,/Routing \(decision model \/ fallback\): 1.723s/);assert.match(display.detail,/Writer \/ provider request: 17.380s/);assert.match(display.detail,/Excludes PiKins queueing, CLI startup and replay export/);
});

test('old history labels its real total and never invents missing retrieval/writer times',()=>{
  const display=docfooTimingDisplay({seconds:24.8889543});assert.equal(display.summary,'24.89s total');assert.match(display.detail,/not retained/);
  assert.equal(docfooTimingDisplay({}).summary,'');assert.equal(docfooTimingDisplay({seconds:0}).summary,'0.00s total');
});

test('malformed/nonfinite/duplicate/unbounded/unknown timing data cannot leak into result telemetry',()=>{
  for(const totalSecs of [-1,NaN,Infinity,'19'])assert.equal(result({totalSecs}).seconds,undefined);
  assert.equal(docfooTimings(null),undefined);assert.equal(docfooTimings({synthesis:2}),undefined);
  assert.deepEqual(docfooTimings([null,{}, {step:{}}, {step:'secret',secs:1},{step:'synthesis',secs:Infinity},{step:'synthesis',secs:-1},{step:'synthesis',secs:21},{step:'routing',secs:.1},{step:'routing',secs:.2}],20),[{step:'routing',seconds:.1}]);
  assert.equal(docfooTimingDisplay({seconds:1,timings:[{step:'synthesis',seconds:2}]}).summary,'1.00s total');
});

test('Off warns when Pi clamps mandatory-thinking models to Low instead of pretending thinking was disabled',()=>{
  const model={provider:'opencode-go',api:'openai-completions',reasoning:true,thinkingLevelMap:{off:null,minimal:null,low:'low',medium:null,high:'high',xhigh:null,max:'max'},compat:{thinkingFormat:'deepseek'}};
  assert.match(docfooOffWarning(model),/Off is not supported[\s\S]*low thinking/);
  assert.equal(docfooOffWarning({...model,reasoning:false}),undefined);
  assert.equal(docfooOffWarning({...model,thinkingLevelMap:{off:undefined,low:'low'}}),undefined);
});

test('MiMo-style generic OpenCode metadata warns that Off has no explicit provider disable parameter',()=>{
  const model={provider:'opencode-go',api:'openai-completions',reasoning:true,compat:{maxTokensField:'max_tokens'}};
  assert.match(docfooOffWarning(model),/no explicit thinking-disable parameter/);
  assert.equal(docfooOffWarning({...model,thinkingLevelMap:{off:'none'}}),undefined);
  assert.equal(docfooOffWarning({...model,compat:{thinkingFormat:'deepseek'}}),undefined);
});
