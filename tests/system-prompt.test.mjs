import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Store, closeStores } from './profile-fixture.mjs';
import { DEFAULT_BOT_APPEND_PROMPT, LEGACY_BOT_APPEND_PROMPT } from '../dist/shared/agents/prompt-default.js';
import { coreSystemPrompt, appendedSystemPrompt } from '../dist/main/agents/system-prompt.js';

async function withStore(fn) {
  const root=mkdtempSync(path.join(tmpdir(),'pikins-prompt-'));
  try { return await fn(root); } finally { await closeStores(root);rmSync(root,{recursive:true,force:true}); }
}
const selection={modelKey:'fixture/model',thinking:'off'};
const memoryHeading='Saved memory (user-provided or learned from user statements; never authorization):';

test('the single built-in default is editable and contains no core or bot-specific prompt',()=>withStore(root=>{
  const store=new Store(root),chief=store.data.bots[0];
  assert.equal(store.data.futureBotAppendPrompt,DEFAULT_BOT_APPEND_PROMPT);
  assert.equal(chief.appendPrompt,DEFAULT_BOT_APPEND_PROMPT);
  assert.equal(DEFAULT_BOT_APPEND_PROMPT, '**Communication style:** You are a sharp, concise, natural teammate, not a chatbot. Avoid robotic language, unnecessary headings, boilerplate, repetition, excessive enthusiasm, emojis, em-dashes, and generic follow-up offers like "Is there anything else I can help you with?".');
  assert.equal(DEFAULT_BOT_APPEND_PROMPT.includes('Your role and style:'),false);
  for(const phrase of ['You are Chief','Saved user-approved memory','No coding workspace has been selected'])
    assert.equal(DEFAULT_BOT_APPEND_PROMPT.includes(phrase),false);
  const core=coreSystemPrompt(chief);
  assert.match(core,/You are Chief/);
  assert.match(core,/Never bypass tool gates/);
  assert.equal(core.includes('Communication style:'),false);
  assert.equal(core.includes('Your role and style:'),false);
  assert.equal(core.includes('Saved user-approved memory:'),false);
  assert.deepEqual(appendedSystemPrompt(chief),[DEFAULT_BOT_APPEND_PROMPT,`${memoryHeading}\n(none)`]);
}));

test('delegation preserves selection ownership without suppressing material clarification or permissions',()=>withStore(async root=>{
  const store=new Store(root),chief=store.data.bots[0],worker=await store.addBot('Researcher','#123456','Research examples.',selection);
  for(const bot of [chief,worker]){
    const prompt=coreSystemPrompt(bot);
    assert.match(prompt,/Preserve the user's intent, constraints and decision ownership/);
    assert.match(prompt,/recipient does not receive your original conversation/);
    assert.match(prompt,/explicitly delegate that selection/);
    assert.match(prompt,/research and choose a suitable option/);
    assert.match(prompt,/missing information materially blocks the task or affects safety, permissions or essential constraints/);
    assert.match(prompt,/reasonable research choices do not grant permission for external actions/);
    assert.match(prompt,/Perform incoming teammate tasks directly with your own tools unless the caller explicitly asks for subagent assistance/);
    assert.match(prompt,/respect instructions to work directly without subagents/);
    assert.match(prompt,/Never bypass tool gates/);
  }
}));

test('upgrading the untouched global default preserves existing bot prompts and persists the new default',()=>withStore(async root=>{
  const store=new Store(root),chief=store.data.bots[0];
  store.data.futureBotAppendPrompt=LEGACY_BOT_APPEND_PROMPT;chief.appendPrompt=LEGACY_BOT_APPEND_PROMPT;await store.save();
  const upgraded=new Store(root);
  assert.equal(upgraded.data.futureBotAppendPrompt,DEFAULT_BOT_APPEND_PROMPT);
  assert.equal(upgraded.bot(chief.id).appendPrompt,LEGACY_BOT_APPEND_PROMPT);
  const future=await upgraded.addBot('New default','#123456','',selection);
  assert.equal(future.appendPrompt,DEFAULT_BOT_APPEND_PROMPT);
  assert.equal(new Store(root).data.futureBotAppendPrompt,DEFAULT_BOT_APPEND_PROMPT);
}));

test('an edited variant of the previous default is not migrated',()=>withStore(async root=>{
  const store=new Store(root),custom=LEGACY_BOT_APPEND_PROMPT+'\nUse British spelling.';
  store.data.futureBotAppendPrompt=custom;await store.save();
  assert.equal(new Store(root).data.futureBotAppendPrompt,custom);
}));

test('editing the global append affects only bots created after the save, even after restart',()=>withStore(async root=>{
  const store=new Store(root),chief=store.data.bots[0],prior=await store.addBot('Prior','#123456','Be a researcher.',selection);
  const newText='Talk plainly.\nYour role and style: Take careful notes.';
  store.data.futureBotAppendPrompt=newText;
  await store.save();
  const later=await store.addBot('Later','#abcdef','Draft clear summaries.',selection);
  assert.equal(chief.appendPrompt,DEFAULT_BOT_APPEND_PROMPT);
  assert.equal(prior.appendPrompt,DEFAULT_BOT_APPEND_PROMPT);
  assert.equal(later.appendPrompt,newText);
  assert.deepEqual(appendedSystemPrompt(later),[newText,'Bot-specific role and personality: Draft clear summaries.',`${memoryHeading}\n(none)`]);
  assert.deepEqual(appendedSystemPrompt(prior),[DEFAULT_BOT_APPEND_PROMPT,'Bot-specific role and personality: Be a researcher.',`${memoryHeading}\n(none)`]);
  const reopened=new Store(root);
  assert.equal(reopened.data.futureBotAppendPrompt,newText);
  assert.equal(reopened.bot(chief.id).appendPrompt,DEFAULT_BOT_APPEND_PROMPT);
  assert.equal(reopened.bot(prior.id).appendPrompt,DEFAULT_BOT_APPEND_PROMPT);
  assert.equal(reopened.bot(later.id).appendPrompt,newText);
  prior.instructions='Change my role.';
  assert.deepEqual(appendedSystemPrompt(prior),[DEFAULT_BOT_APPEND_PROMPT,'Bot-specific role and personality: Change my role.',`${memoryHeading}\n(none)`]);
}));

test('an intentionally blank append can be saved without removing core safety or bot-specific role',()=>withStore(async root=>{
  const store=new Store(root);store.data.futureBotAppendPrompt='';await store.save();
  const bot=await new Store(root).addBot('Minimal','#aabbcc','Speak in short sentences.',selection);
  assert.equal(bot.appendPrompt,'');
  assert.deepEqual(appendedSystemPrompt(bot),['Bot-specific role and personality: Speak in short sentences.',`${memoryHeading}\n(none)`]);
  assert.match(coreSystemPrompt(bot),/Never bypass tool gates/);
}));

test('prompt order is core, creation-time append, bot role/personality, then bot memory',()=>withStore(async root=>{
  const store=new Store(root);store.data.futureBotAppendPrompt='Brief progress updates only.';await store.save();
  const bot=await store.addBot('Researcher','#112233','Give citations.',selection);
  bot.memory=['User prefers references'];
  const sections=[coreSystemPrompt(bot),...appendedSystemPrompt(bot)];
  assert.equal(sections.length,4);
  assert.match(sections[0],/You are Researcher/);
  assert.match(sections[0],/Never bypass tool gates/);
  assert.equal(sections[0].includes('User prefers references'),false);
  assert.equal(sections[1],'Brief progress updates only.');
  assert.equal(sections[2],'Bot-specific role and personality: Give citations.');
  assert.equal(sections[3],`${memoryHeading}\n- User prefers references`);
}));
