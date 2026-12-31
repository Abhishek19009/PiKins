import {test} from 'node:test';
import assert from 'node:assert/strict';
import {activityForTool} from '../dist/main/agents/activity.js';

test('activity describes the real operation without exposing arguments or credentials',()=>{
  assert.equal(activityForTool('navigate',{url:'https://www.amazon.in/cart?token=DO_NOT_DISPLAY'}),'Opening amazon.in…');
  assert.equal(activityForTool('bot_status',{}),'Checking on your team…');
  assert.equal(activityForTool('composio_find_tools',{query:'DO_NOT_DISPLAY'}),'Finding tools in your connected apps…');
  const grant={id:'grant1',toolkit:'gmail'};
  assert.equal(activityForTool('composio_execute_tool',{grantId:'grant1',args:{body:'DO_NOT_DISPLAY'}},{grants:[grant]}),'Working in Gmail…');
  assert.equal(activityForTool('delegate_to_bot',{botId:'worker',task:'DO_NOT_DISPLAY'},{bots:[{id:'worker',name:'Writer'}]}),'Asking Writer for help…');
  assert.equal(activityForTool('run_project_task',{script:'DO_NOT_DISPLAY'}),'Running an approved project task…');
  assert.equal(activityForTool('workspace_info',{}),'Checking my selected workspace…');
  assert.equal(activityForTool('delete_file',{path:'DO_NOT_DISPLAY'}),'Removing a file from the approved workspace…');
});
