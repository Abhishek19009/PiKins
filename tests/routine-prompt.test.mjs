import {test} from 'node:test';
import assert from 'node:assert/strict';
import {scheduledPrompt,scheduledRoutineName} from '../dist/main/agents/routine-prompt.js';

test('scheduled prompts keep the task for the bot but expose only the routine name to chat',()=>{
  const prompt=scheduledPrompt({name:'Insert IST Time into Testing_Docs',prompt:'Write the current time into a private document.'});
  assert.equal(prompt,'[Scheduled routine: Insert IST Time into Testing_Docs]\nWrite the current time into a private document.');
  assert.equal(scheduledRoutineName(prompt),'Insert IST Time into Testing_Docs');
  assert.equal(scheduledRoutineName('[Scheduled routine: Legacy]\nPreviously saved task'),'Legacy');
  assert.equal(scheduledRoutineName('Ask about [Scheduled routine: Legacy]\nTask'),null);
  assert.equal(scheduledRoutineName('[Scheduled routine: Legacy]'),null);
  assert.equal(scheduledRoutineName(scheduledPrompt({name:'Multiline\nname',prompt:'Task'})),'Multiline name');
});
