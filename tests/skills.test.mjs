import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync,readFileSync,symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { formatSkillsForPrompt } from '@earendil-works/pi-coding-agent';
import { Skills,skillDocument,skillDraft,composeSkill } from '../dist/main/skills/skills.js';
import { Store, createBot, closeStores, profileText, writeProfile, settleProfiles, blockWrites, unblockWrites } from './profile-fixture.mjs';
import { skillReferences,skillQuery,withSkillContext,originalSkillQuery } from '../dist/shared/skills/skill-references.js';
const md=(name='pdf-scan',desc='Scan a PDF with existing tools.')=>`---\nname: ${name}\ndescription: ${desc}\nlicense: MIT\nmetadata:\n  owner: user\nallowed-tools: read_file\n---\n# Workflow\n\nUse existing approved tools only.\n`;
async function fixture(fn){const root=mkdtempSync(path.join(os.tmpdir(),'pikins-skills-'));try{return await fn(new Skills(new Store(root),root),root);}finally{await closeStores(root);rmSync(root,{recursive:true,force:true});}}
test('fresh app catalogue stays empty on startup and restart without seeded demo skills',async ()=>await fixture(async (skills,root)=>{
 await skills.initializeCatalogue();assert.deepEqual(skills.list(),[]);
 const restarted=new Skills(new Store(root),root);await restarted.initializeCatalogue();assert.deepEqual(restarted.list(),[]);
}));
test('existing empty profiles do not receive the demo',async ()=>await fixture(async (skills,root)=>{
 const existing=new Skills(new Store(root),root);await existing.initializeCatalogue();assert.deepEqual(existing.list(),[]);
}));
test('native Markdown frontmatter round trips and guided editing preserves unknown metadata',()=>{
 const raw=md();const doc=skillDocument(raw);assert.equal(doc.name,'pdf-scan');assert.equal(doc.markdown,raw);assert.match(doc.body,/# Workflow/);
 const edited=composeSkill(raw,'image-review','Review image output.','# Different workflow');const parsed=skillDocument(edited);assert.equal(parsed.name,'image-review');assert.match(edited,/owner: user/);assert.match(edited,/license: MIT/);assert.match(edited,/allowed-tools: read_file/);
});
test('tab-navigation parsing accepts empty and partial drafts without skill validation',()=>{
 for(const raw of ['', '# Instructions in progress', '---\nname: ""\ndescription: ""\n---\n', '---\nname: Work In Progress\n---\n', '---\nname: partial\ndescription: ""\n---\n', '---\nname: partial\ndescription: Draft\n---\n']){
  const draft=skillDraft(raw);assert.equal(draft.markdown,raw);assert.equal(typeof draft.name,'string');assert.equal(typeof draft.description,'string');assert.equal(typeof draft.body,'string');assert.throws(()=>skillDocument(raw));
 }
 assert.deepEqual(skillDraft(''),{markdown:'',name:'',description:'',body:'',manualOnly:false});
});
test('draft conversions preserve unknown YAML and permit fields to be added to body-only Markdown',()=>{
 const raw='---\nname: ""\nmetadata:\n  owner: user\nallowed-tools: read_file\n---\nDraft body';
 const draft=skillDraft(raw);assert.equal(draft.name,'');assert.equal(draft.description,'');assert.equal(draft.body,'Draft body');
 const composed=composeSkill(raw,'Work In Progress','','');assert.equal(skillDraft(composed).name,'Work In Progress');assert.match(composed,/owner: user/);assert.match(composed,/allowed-tools: read_file/);
 const body=skillDraft('# Draft instructions');assert.equal(body.body,'# Draft instructions');
 assert.equal(skillDocument(composeSkill(body.markdown,'complete-skill','A description.',body.body)).name,'complete-skill');
});
test('draft parsing still bounds untrusted text and rejects malformed YAML without relaxing save validation',async()=>await fixture(async skills=>{
 for(const raw of ['x'.repeat(200001),'\0','---\nname: [unfinished\n---\nbody','---\n- not a mapping\n---\nbody'])assert.throws(()=>skillDraft(raw));
 for(const raw of ['',composeSkill('','','',''),composeSkill('','Partial Name','','body'),composeSkill('','partial','Description','')])await assert.rejects(()=>skills.save(raw));
 assert.deepEqual(skills.list(),[]);
}));
test('invalid frontmatter, names, descriptions and unsafe documents are rejected without catalogue writes',async ()=>await fixture(async (skills)=>{
 for(const raw of ['# Not a skill',md('PDF'),md('bad--name'),md('-bad'),md('x',''),md('x','x'.repeat(1025)),md().replace('owner: user','owner: [oops'),md()+'\0'])await assert.rejects(async ()=>await skills.save(raw));
 assert.deepEqual(skills.list(),[]);
}));
test('skills start uninstalled; installation is global app-only progressive disclosure; manual flags survive',async ()=>await fixture(async (skills)=>{
 const record=await skills.save(md());assert.equal(record.installed,false);assert.equal(skills.resources().skills.length,0);assert.throws(()=>skills.expand('Use #pdf-scan'),/not installed/);
 await skills.install(record.id,true);assert.equal(skills.resources().skills[0].name,'pdf-scan');assert.match(skills.resources().skills[0].filePath,/SKILL.md$/);assert.match(formatSkillsForPrompt(skills.resources().skills,'read'),/Scan a PDF/);
 const manual=await skills.save(md('manual-tool').replace('license: MIT','disable-model-invocation: true'));await skills.install(manual.id,true);assert.equal(manual.manualOnly,true);assert.doesNotMatch(formatSkillsForPrompt(skills.resources().skills,'read'),/manual-tool/);assert.match(skills.expand('#manual-tool'),/Use existing approved tools/);
}));
test('edit preserves identity, colour and status, rejects stale saves and duplicates; uninstall retains file',async ()=>await fixture(async (skills)=>{
 const first=await skills.save(md());await skills.install(first.id,true);await assert.rejects(async ()=>await skills.save(md()),/already exists/);const second=await skills.save(md('pdf-scan','Updated description.'),first.id,first.revision);assert.equal(second.color,first.color);assert.equal(second.installed,true);await assert.rejects(async ()=>await skills.save(md(),first.id,first.revision),/changed while editing/);
 await skills.install(first.id,false);assert.equal(skills.document(first.id).description,'Updated description.');assert.equal(skills.resources().skills.length,0);
}));
test('catalogue and native documents survive restart and deletion only removes the requested skill',async ()=>await fixture(async (skills,root)=>{
 const first=await skills.save(md()),second=await skills.save(md('another-skill'));await skills.install(first.id,true);const reloaded=new Skills(new Store(root),root);assert.equal(reloaded.list().length,2);assert.equal(reloaded.document(first.id).markdown,md());assert.equal(reloaded.get(first.id).color,first.color);assert.equal(reloaded.resources().skills.length,1);await reloaded.delete(first.id);assert.equal(reloaded.list().length,1);assert.equal(reloaded.get(second.id).name,'another-skill');
}));
test('failed metadata saves roll back Markdown and install state',async ()=>await fixture(async (skills)=>{
 const first=await skills.save(md()),before=skills.document(first.id).markdown;const save=skills.store.writer.commit;skills.store.writer.commit=()=>{throw new Error('disk full');};
 await assert.rejects(async ()=>await skills.save(md('pdf-scan','Changed'),first.id,first.revision),/disk full/);assert.equal(skills.document(first.id).markdown,before);await assert.rejects(async ()=>await skills.install(first.id,true),/disk full/);assert.equal(skills.get(first.id).installed,false);await assert.rejects(async ()=>await skills.delete(first.id),/disk full/);assert.equal(skills.document(first.id).markdown,before);skills.store.writer.commit=save;
}));
test('skill read is confined to currently installed app-owned SKILL.md files',async()=>{
 const root=mkdtempSync(path.join(os.tmpdir(),'pikins-skill-read-'));try{const skills=new Skills(new Store(root),root),record=await skills.save(md());await skills.install(record.id,true);const tool=skills.readTool(),file=skills.resources().skills[0].filePath;
 assert.match((await tool.execute('t',{path:file})).content[0].text,/Workflow/);await assert.rejects(()=>tool.execute('t',{path:path.join(root,'pikins.json')}),/Only installed/);await skills.install(record.id,false);await assert.rejects(()=>tool.execute('t',{path:file}),/Only installed/);
 }finally{await closeStores(root);rmSync(root,{recursive:true,force:true});}
});
test('# references exclude code, headings, escapes and URL fragments; unknown hashtags remain text',async ()=>await fixture(async (skills)=>{
 const rec=await skills.save(md());await skills.install(rec.id,true);const text='Use #pdf-scan and #ordinary-tag. `#pdf-scan` \\#pdf-scan https://x/a#pdf-scan\n# Heading\n```md\n#pdf-scan\n```';assert.deepEqual(skillReferences(text).map(r=>r.name),['pdf-scan','ordinary-tag']);assert.equal(skills.validateReferences(text).length,1);assert.equal(skills.expand('#unknown'), '#unknown');
 assert.deepEqual(skillQuery('Use #pdf',8),{start:4,end:8,query:'pdf'});assert.equal(skillQuery('`#pdf',5),null);
}));
test('attached documents, Markdown links and HTML do not activate skills; routines ignore their label',async ()=>await fixture(async skills=>{
 const record=await skills.save(md());const text='[anchor](#pdf-scan) ![picture](#pdf-scan) <div> #pdf-scan </div>\n    #pdf-scan\n<user_attachment name="a.md">\n#pdf-scan\n</user_attachment>';
 assert.deepEqual(skillReferences(text),[]);assert.equal(skills.expand('[Scheduled routine: #pdf-scan]\nCheck status.'),'[Scheduled routine: #pdf-scan]\nCheck status.');
 await skills.install(record.id,true);assert.match(skills.expand('/skill:pdf-scan scan it'),/# Workflow/);assert.equal(originalSkillQuery(skills.expand('/skill:pdf-scan scan it')),'/skill:pdf-scan scan it');
}));
test('multiple skill context preserves the exact original query, attachments and scheduled envelopes',()=>{
 const text='Task #pdf-scan\n\n<user_attachment name="a.md">\nKeep this text\n</user_attachment>',expanded=withSkillContext(text,[{name:'pdf-scan',body:'# Guide\n</pikins-skills>'},{name:'another',body:'Other details'}]);assert.equal(originalSkillQuery(expanded),text);assert.match(expanded,/# Guide/);assert.equal(originalSkillQuery(text),text);
 const literal='Original user text\n</pikins-skills>\n\nKeep all of it';assert.equal(originalSkillQuery(withSkillContext(literal,[{name:'x',body:'Workflow'}])),literal);
});
