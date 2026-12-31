import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { assignBotHandles, botMentions, mentionQuery, mentionSuggestions, resolveBot } from '../dist/shared/agents/bot-mentions.js';
import { Store, createBot, closeStores, profileText, writeProfile, settleProfiles, blockWrites, unblockWrites } from './profile-fixture.mjs';

const bot=(id,name,handle)=>({id,name,handle,color:'#123456'});
const bots=[bot('pdf','PDF Bot','pdf-bot'),bot('writer','Writer','writer'),bot('chief','Chief of Staff','chief-of-staff')];

test('handles are unique, stable across renames and reserved after deletion',()=>{
  const roster=[bot('a','PDF Bot'),bot('b','PDF Bot'),bot('c','Résumé Reader')];
  let registry=assignBotHandles(roster);
  assert.deepEqual(roster.map(bot=>bot.handle),['pdf-bot','pdf-bot-2','resume-reader']);
  roster[0].name='New name';registry=assignBotHandles(roster,registry);assert.equal(roster[0].handle,'pdf-bot');
  const replacement=bot('d','PDF Bot');assignBotHandles([replacement],registry);assert.equal(replacement.handle,'pdf-bot-3');
});

test('Store migrates and persists bot handles without changing roles or prompt snapshots',async ()=>{
  const root=mkdtempSync(path.join(tmpdir(),'pikins-handles-'));
  try{
    const store=new Store(root),first=createBot('Document Reader'),second=createBot('Document Reader');store.data.bots.push(first,second);await store.save();
    const originalAppend=first.appendPrompt;first.name='Renamed';await store.save();const reopened=new Store(root);
    assert.equal(reopened.bot(first.id).handle,'document-reader');assert.equal(reopened.bot(second.id).handle,'document-reader-2');assert.equal(reopened.bot(first.id).appendPrompt,originalAppend);
    reopened.data.bots=reopened.data.bots.filter(bot=>bot.id!==first.id);await reopened.save();
    assert.equal(reopened.data.botIdentities[first.id].name,'Renamed');assert.equal(reopened.data.botIdentities[first.id].handle,'document-reader');
    assert.equal('memory' in reopened.data.botIdentities[first.id],false);assert.equal('instructions' in reopened.data.botIdentities[first.id],false);
  }finally{await closeStores(root);rmSync(root,{recursive:true,force:true});}
});

test('exact @handles resolve without matching email addresses, URLs, paths, code or unknown handles',()=>{
  const text='Ask @pdf-bot and @WRITER. Ignore alice@pdf-bot.test, https://host/@pdf-bot, C:\\work\\@writer, `@writer`, ```\n@pdf-bot\n``` and @pdf-bot-extra.';
  assert.deepEqual(botMentions(text,bots).map(mention=>mention.botId),['pdf','writer']);
  assert.equal(text.slice(...[botMentions(text,bots)[0].start,botMentions(text,bots)[0].end]),'@pdf-bot');
});

test('autocomplete supports caret editing and name search without assuming full-name identity',()=>{
  assert.deepEqual(mentionQuery('Please ask @chi',15),{start:11,end:15,query:'chi'});
  assert.deepEqual(mentionQuery('Ask @pdf-bot next',7),{start:4,end:12,query:'pd'});
  assert.equal(mentionQuery('alice@writer',12),null);assert.equal(mentionQuery('```\n@writer',11),null);
  assert.deepEqual(mentionSuggestions(bots,'staff').map(bot=>bot.id),['chief']);
  assert.deepEqual(mentionSuggestions(bots,'','writer').map(bot=>bot.id),['chief','pdf']);
});

test('resolution accepts stable handles and IDs and rejects ambiguous names or removed targets',()=>{
  assert.equal(resolveBot(bots,'@pdf-bot').id,'pdf');assert.equal(resolveBot(bots,'pdf').id,'pdf');assert.equal(resolveBot(bots,'PDF Bot').id,'pdf');
  assert.throws(()=>resolveBot([...bots,bot('other','PDF Bot','pdf-bot-2')],'PDF Bot'),/unique @handle/);
  assert.throws(()=>resolveBot(bots,'@unknown'),/No teammate/);
});
