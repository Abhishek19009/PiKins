import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Store, createBot, closeStores, profileText, PROFILE_DATABASE } from './profile-fixture.mjs';

test('closed pre-restore writers cannot overwrite installed data, while a newly opened store remains writable', async () => {
  const root=mkdtempSync(path.join(tmpdir(),'pikins-retired-store-'));
  try {
    const old=new Store(root),oldRevision=old.revision,restored=structuredClone(old.data),chief=createBot('Restored Chief','#54bfae','chief');
    restored.bots=[chief,...restored.bots.filter(bot=>bot.id==='builtin-docfoo')];restored.activeBotId=chief.id;
    await old.close();
    for(const suffix of ['', '-wal', '-shm'])rmSync(path.join(root,PROFILE_DATABASE+suffix),{force:true});
    writeFileSync(path.join(root,'pikins.json'),JSON.stringify(restored),{mode:0o600});
    const fresh=new Store(root),installed=profileText(fresh.file);
    old.data.bots[0].instructions='A delayed callback from the previous runtime';
    await old.save();old.retire();await old.save();
    assert.equal(profileText(fresh.file),installed);assert.equal(old.revision,oldRevision);assert.equal(fresh.data.activeBotId,chief.id);
    await fresh.updateBot(chief.id,bot=>{bot.instructions='New runtime edit';});
    const saved=profileText(fresh.file);await old.save();assert.equal(profileText(fresh.file),saved);
    assert.equal(new Store(root).bot(chief.id).instructions,'New runtime edit');
  } finally {await closeStores(root);rmSync(root,{recursive:true,force:true});}
});
