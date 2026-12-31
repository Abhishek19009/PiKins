import test from 'node:test';
import assert from 'node:assert/strict';
import { AppearancePreferences } from '../dist/renderer/app/appearance.js';
import { botUiState } from '../dist/shared/agents/bot-ui-state.js';

const dark={theme:'dark',chatFontSize:16,animations:true,chatWidth:'adaptive'};
test('appearance preview saves once, validates changes, and never writes on receiving status',async()=>{
  const writes=[],previews=[];
  const prefs=new AppearancePreferences(async(name,value)=>{writes.push([name,value]);return true;},value=>previews.push(value),()=>assert.fail('unexpected error'));
  prefs.receive({...dark,theme:'light'});assert.equal(prefs.value.theme,'light');
  prefs.update({chatFontSize:18});prefs.update({chatFontSize:20});prefs.update({animations:false});
  prefs.receive(dark);assert.deepEqual(prefs.value,{...dark,theme:'light',chatFontSize:20,animations:false});
  prefs.update({chatFontSize:41});prefs.update({chatFontSize:14.5});assert.equal(prefs.value.chatFontSize,20);
  await prefs.save();assert.deepEqual(writes,[['settings:appearance',{...dark,theme:'light',chatFontSize:20,animations:false}]]);
  prefs.receive(prefs.value);await prefs.save();assert.equal(writes.length,1);assert.equal(previews.length,4);
});
test('rapid changes during an in-flight appearance save serialize and keep the latest values',async()=>{
  let release;const gate=new Promise(resolve=>{release=resolve;}),writes=[];
  const prefs=new AppearancePreferences(async(_name,value)=>{writes.push(value);if(writes.length===1)await gate;return true;},()=>{},()=>assert.fail('unexpected error'));
  prefs.update({theme:'light'});const saving=prefs.save();
  prefs.update({chatFontSize:40});prefs.update({animations:false,chatWidth:'full'});prefs.receive(dark);
  assert.equal(writes.length,1);assert.deepEqual(prefs.value,{...dark,theme:'light',chatFontSize:40,animations:false,chatWidth:'full'});
  release();await saving;assert.deepEqual(writes,[{...dark,theme:'light'},{...dark,theme:'light',chatFontSize:40,animations:false,chatWidth:'full'}]);
  await prefs.save();assert.equal(writes.length,2);
});
test('failed appearance saves report an error and restore confirmed preferences, not defaults',async()=>{
  const errors=[],previews=[];
  const prefs=new AppearancePreferences(async()=>{throw new Error('Disk full');},value=>previews.push(value),error=>errors.push(error));
  prefs.receive({...dark,theme:'light',chatFontSize:18,animations:false});prefs.update({theme:'dark',chatFontSize:22,chatWidth:'full'});await prefs.save();
  assert.deepEqual(prefs.value,{...dark,theme:'light',chatFontSize:18,animations:false});assert.deepEqual(errors,['Disk full']);assert.deepEqual(previews.at(-1),prefs.value);
});
test('sketch previews survive stale snapshots and save the last chosen variant',async()=>{
  const writes=[];
  const prefs=new AppearancePreferences(async(_name,value)=>{writes.push(value);return true;},()=>{},()=>assert.fail('unexpected error'));
  prefs.update({theme:'excalidraw-light'});prefs.receive(dark);assert.equal(prefs.value.theme,'excalidraw-light');
  prefs.update({theme:'excalidraw-dark'});await prefs.save();assert.equal(writes.length,1);assert.equal(writes[0].theme,'excalidraw-dark');
});
test('width-only preferences preview, save and receive independently of font/theme changes',async()=>{
  const writes=[],previews=[];
  const prefs=new AppearancePreferences(async(_name,value)=>{writes.push(value);return true;},value=>previews.push(value),()=>assert.fail('unexpected error'));
  prefs.receive({...dark,chatWidth:'full'});assert.equal(previews.at(-1).chatWidth,'full');
  prefs.update({chatWidth:'adaptive'});prefs.update({chatWidth:'invalid'});await prefs.save();
  assert.deepEqual(writes,[dark]);assert.deepEqual(prefs.value,dark);
});
test('visual state precedence is bot-scoped, reliable, and ignores historical decisions',()=>{
  const view={busy:true,qna:[{status:'pending'}]};
  assert.equal(botUiState('one',view,[{botId:'one',status:'pending'}]),'approval');
  assert.equal(botUiState('one',view,[{botId:'other',status:'pending'}]),'qna');
  assert.equal(botUiState('one',{busy:true,qna:[{status:'answered'}]},[]),'working');
  assert.equal(botUiState('one',{busy:false,qna:[{status:'cancelled'}]},[{botId:'one',status:'interrupted'}]),'idle');
  assert.equal(botUiState('one',undefined,[]),'idle');
});
