import { mkdirSync, readFileSync, writeFileSync, renameSync, existsSync, lstatSync, realpathSync, rmSync, mkdtempSync } from 'node:fs';
import path from 'node:path';
import { randomUUID, randomInt } from 'node:crypto';
import { parseDocument } from 'yaml';
import { loadSkills, defineTool } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import { scheduledRoutineName } from '../agents/routine-prompt.js';
import type { Store } from '../storage/store.js';
import type { SkillInfo, SkillDocument } from '../../shared/contracts/ipc.js';
import { skillReferences, withSkillContext } from '../../shared/skills/skill-references.js';
export interface BundledSkill { markdown: string; files?: Record<string, string>; }
export const validSkillReference = (name: string): boolean => /^(?:references|reference)\/[a-zA-Z0-9_-]+\.md$/.test(name);
const COLORS=['#507dab','#7663ad','#ad597a','#4b887a','#937638','#547a4f','#a46444','#61748f'];
const NAME=/^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const split=(markdown:string,required=true)=>{const match=/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(markdown);if(!match){if(required)throw new Error('A skill needs YAML frontmatter between --- lines, with name and description.');return {header:'',body:markdown};}return {header:match[1]!,body:markdown.slice(match[0].length)};};
const validMarkdown=(markdown:string)=>{if(typeof markdown!=='string'||Buffer.byteLength(markdown)>200_000||markdown.includes('\0'))throw new Error('Skill Markdown must be valid text and at most 200 KB.');};
export function skillDraft(markdown:string):SkillDocument {
  validMarkdown(markdown);
  const {header,body}=split(markdown,false),doc=parseDocument(header||'{}');if(doc.errors.length)throw new Error(`Invalid YAML: ${doc.errors[0]!.message}`);
  const fields=doc.toJS({maxAliasCount:20}) as Record<string,unknown>;
  if(!fields||Array.isArray(fields)||typeof fields!=='object')throw new Error('Skill frontmatter must be a mapping.');
  return {markdown,name:typeof fields.name==='string'?fields.name:'',description:typeof fields.description==='string'?fields.description:'',body,manualOnly:fields['disable-model-invocation']===true};
}
export function skillDocument(markdown:string):SkillDocument {
  validMarkdown(markdown);
  const {header,body}=split(markdown),doc=parseDocument(header);if(doc.errors.length)throw new Error(`Invalid YAML: ${doc.errors[0]!.message}`);
  const fields=doc.toJS({maxAliasCount:20}) as Record<string,unknown>;
  if(!fields||Array.isArray(fields)||typeof fields!=='object')throw new Error('Skill frontmatter must be a mapping.');
  const name=fields.name,description=fields.description;
  if(typeof name!=='string'||name.length>64||!NAME.test(name))throw new Error('Name must be 1–64 lowercase letters/numbers with single hyphens between words.');
  if(typeof description!=='string'||!description.trim()||description.length>1024)throw new Error('Description is required (up to 1,024 characters).');
  if(!body.trim())throw new Error('Add skill instructions.');
  if(fields['disable-model-invocation']!==undefined&&typeof fields['disable-model-invocation']!=='boolean')throw new Error('disable-model-invocation must be true or false.');
  if(typeof fields.compatibility==='string'&&fields.compatibility.length>500)throw new Error('Compatibility must be at most 500 characters.');
  return {markdown,name,description:description.trim(),body,manualOnly:fields['disable-model-invocation']===true};
}
export function composeSkill(markdown:string,name:string,description:string,body:string):string {
  const header=markdown?split(markdown,false).header:'',doc=parseDocument(header||'{}');if(doc.errors.length)throw new Error('Fix invalid YAML in the raw editor first.');doc.set('name',name);doc.set('description',description);
  return `---\n${doc.toString()}---\n${body}`;
}
export class Skills {
  readonly root:string;
  revision=0;
  private catalogueInitialized=false;
  private changes:Promise<void>=Promise.resolve();
  private serialize<T>(change:()=>Promise<T>):Promise<T>{const pending=this.changes.then(change);this.changes=pending.then(()=>undefined,()=>undefined);return pending;}
  initializeCatalogue():Promise<void>{return this.serialize(()=>this.initializeCatalogueNow());}
  save(markdown:string,id?:string,expectedRevision?:number):Promise<SkillInfo>{return this.serialize(()=>this.saveNow(markdown,id,expectedRevision));}
  install(id:string,installed:boolean):Promise<void>{return this.serialize(()=>this.installNow(id,installed));}
  delete(id:string):Promise<void>{return this.serialize(()=>this.deleteNow(id));}
  syncPlugin(plugin:NonNullable<SkillInfo['plugin']>,entries:readonly BundledSkill[],installed?:boolean):Promise<void>{return this.serialize(()=>this.syncPluginNow(plugin,entries,installed));}
  disablePlugin(plugin:'marimo'):Promise<void>{return this.serialize(()=>this.disablePluginNow(plugin));}
  copy(id:string):Promise<SkillInfo>{return this.serialize(()=>this.copyNow(id));}
  private native:ReturnType<typeof loadSkills>={skills:[],diagnostics:[]};
  constructor(private store:Store,dataRoot:string){const records=this.store.data.skills??[];if(new Set(records.map(s=>s.id)).size!==records.length||new Set(records.map(s=>s.name)).size!==records.length)throw new Error('Skill catalogue contains duplicate names or IDs. Repair the profile database before continuing.');this.root=path.join(dataRoot,'skills');mkdirSync(this.root,{recursive:true,mode:0o700});this.refresh();}
  private async initializeCatalogueNow():Promise<void> {
    if(this.catalogueInitialized)return;
    const before=this.list(),retired=before.filter(s=>s.plugin==='documents');
    const folders=retired.map(s=>path.dirname(this.file(s.id)));
    if(retired.length){
      await this.store.transaction(() => { this.store.data.skills=this.list().filter(s=>s.plugin!=='documents'); });
      for(const folder of folders)rmSync(folder,{recursive:true,force:true});
      this.refresh();
    }
    this.catalogueInitialized=true;
  }
  private file(id:string):string {
    if(!/^[a-f0-9-]{36}$/.test(id))throw new Error('Invalid skill ID.');const folder=path.join(this.root,id),file=path.join(folder,'SKILL.md');
    if(existsSync(folder)&&(lstatSync(folder).isSymbolicLink()||path.dirname(realpathSync(folder))!==realpathSync(this.root)))throw new Error('Skill paths cannot leave app data.');
    if(existsSync(file)&&lstatSync(file).isSymbolicLink())throw new Error('Skill links are not permitted.');return file;
  }
  list():SkillInfo[]{return this.store.data.skills??[];}
  get(id:string):SkillInfo {const skill=this.list().find(s=>s.id===id);if(!skill)throw new Error('Unknown skill.');return skill;}
  document(id:string):SkillDocument {this.get(id);return skillDocument(readFileSync(this.file(id),'utf8'));}
  resources():ReturnType<typeof loadSkills>{return this.native;}
  private refresh():void {
    this.native=loadSkills({cwd:this.root,agentDir:this.root,includeDefaults:false,skillPaths:this.list().filter(s=>s.installed).map(s=>this.file(s.id))});this.revision++;
  }
  private validateNative(markdown:string):void {
    const dir=mkdtempSync(path.join(this.root,'.validate-'));
    try {const file=path.join(dir,'SKILL.md');writeFileSync(file,markdown,{mode:0o600});const parsed=loadSkills({cwd:this.root,agentDir:this.root,includeDefaults:false,skillPaths:[file]});if(parsed.skills.length!==1)throw new Error(parsed.diagnostics[0]?.message||'Pi could not load this skill.');}
    finally{rmSync(dir,{recursive:true,force:true});}
  }
  private async saveNow(markdown:string,id?:string,expectedRevision?:number):Promise<SkillInfo> {
    const doc=skillDocument(markdown);this.validateNative(markdown);
    const previous=id?this.get(id):undefined;
    if(previous?.plugin)throw new Error('This is a bundled managed skill. Create an editable copy instead.');
    if(previous&&expectedRevision!==previous.revision)throw new Error('This skill changed while editing. Reopen it before saving.');
    const duplicate=this.list().find(s=>s.name===doc.name&&s.id!==id);if(duplicate)throw new Error('A skill with this name already exists. Replace it explicitly or use another name.');
    const now=Date.now(),record:SkillInfo={id:previous?.id??randomUUID(),name:doc.name,description:doc.description,color:previous?.color??COLORS[randomInt(COLORS.length)]!,installed:previous?.installed??false,manualOnly:doc.manualOnly,revision:(previous?.revision??0)+1,createdAt:previous?.createdAt??now,updatedAt:now,...(previous?.files?{files:previous.files}:{})};
    const file=this.file(record.id);mkdirSync(path.dirname(file),{recursive:true,mode:0o700});const old=existsSync(file)?readFileSync(file):undefined;
    const tmp=file+'.'+randomUUID()+'.tmp';writeFileSync(tmp,markdown,{mode:0o600,flag:'wx'});renameSync(tmp,file);
    try {await this.store.transaction(() => { this.store.data.skills=previous?this.list().map(s=>s.id===record.id?record:s):[...this.list(),record]; });}catch(e){if(old)writeFileSync(file,old,{mode:0o600});else rmSync(path.dirname(file),{recursive:true,force:true});throw e;}
    this.refresh();return record;
  }
  private async installNow(id:string,installed:boolean):Promise<void> {const record=this.get(id);if(record.plugin==='marimo')throw new Error('Install or uninstall plugin-provided skills through the Marimo plugin.');if(record.installed===installed)return;if(installed)this.validateNative(this.document(id).markdown);await this.store.transaction(() => { record.installed=installed; });this.refresh();}
  private async deleteNow(id:string):Promise<void> {
    if(this.get(id).plugin)throw new Error('This bundled skill is managed and cannot be deleted. Uninstall it or create an editable copy.');const file=this.file(id),tomb=file+'.deleted';renameSync(file,tomb);
    try {await this.store.transaction(() => { this.store.data.skills=this.list().filter(s=>s.id!==id); });}catch(e){renameSync(tomb,file);throw e;}rmSync(path.dirname(file),{recursive:true,force:true});this.refresh();
  }
  private async syncPluginNow(plugin:NonNullable<SkillInfo['plugin']>,entries:readonly BundledSkill[],installed?:boolean):Promise<void> {
    const records=structuredClone(this.list()),created:string[]=[],backups=new Map<string,Buffer|undefined>();
    const writeAsset=(file:string,content:string)=>{
      if(!backups.has(file))backups.set(file,existsSync(file)?readFileSync(file):undefined);
      mkdirSync(path.dirname(file),{recursive:true,mode:0o700});writeFileSync(file,content,{mode:0o600});
    };
    try {
      for(const entry of entries){
        const doc=skillDocument(entry.markdown);this.validateNative(entry.markdown);
        const files=Object.entries(entry.files??{});if(files.length>40||files.some(([name,text])=>!validSkillReference(name)||Buffer.byteLength(text)>200000))throw new Error('Invalid bundled skill references.');
        let record=records.find(s=>s.plugin===plugin&&(s.name===doc.name||s.name.startsWith(doc.name+'-pikins')));
        if(!record){let name=doc.name,index=1;while(records.some(s=>s.name===name))name=`${doc.name.slice(0,48)}-pikins${index++===1?'':index-1}`;
          const now=Date.now();record={id:randomUUID(),name,description:doc.description,color:COLORS[randomInt(COLORS.length)]!,installed:false,manualOnly:doc.manualOnly,revision:1,createdAt:now,updatedAt:now};
          records.push(record);created.push(record.id);
        }
        const file=this.file(record.id),markdown=record.name===doc.name?entry.markdown:composeSkill(entry.markdown,record.name,doc.description,doc.body);
        writeAsset(file,markdown);
        for(const [name,text] of files)writeAsset(this.referencePath(record,name,true),text);
        Object.assign(record,{plugin,installed:installed??record.installed,files:files.map(([name])=>name),description:doc.description,manualOnly:doc.manualOnly});
      }
      await this.store.transaction(()=>{this.store.data.skills=records;});
    }catch(error){
      for(const [file,bytes] of backups){if(bytes)writeFileSync(file,bytes,{mode:0o600});else rmSync(file,{force:true});}
      for(const id of created)rmSync(path.join(this.root,id),{recursive:true,force:true});
      throw error;
    }
    this.refresh();
  }
  private async disablePluginNow(plugin:'marimo'):Promise<void> {await this.store.transaction(() => { for(const record of this.list())if(record.plugin===plugin)record.installed=false; });this.refresh();}
  private async copyNow(id:string):Promise<SkillInfo> {
    const original=this.get(id),doc=this.document(id);let name=`${doc.name.slice(0,54)}-copy`,index=2;while(this.list().some(s=>s.name===name))name=`${doc.name.slice(0,50)}-copy-${index++}`;
    const copy=await this.saveNow(composeSkill(doc.markdown,name,doc.description,doc.body));
    for(const reference of original.files??[]){const target=this.referencePath(copy,reference,true);mkdirSync(path.dirname(target),{recursive:true,mode:0o700});writeFileSync(target,readFileSync(this.referencePath(original,reference)),{mode:0o600});}
    await this.store.transaction(() => { copy.files=original.files?[...original.files]:undefined; });return copy;
  }
  private referencePath(record:SkillInfo,name:string,forWrite=false):string {
    if(!validSkillReference(name))throw new Error('Invalid skill reference path.');const folder=path.dirname(this.file(record.id)),target=path.join(folder,name);
    let current=folder;for(const part of name.split('/')){current=path.join(current,part);if(existsSync(current)&&lstatSync(current).isSymbolicLink())throw new Error('Skill reference links are not permitted.');}
    if(!forWrite&&(!record.files?.includes(name)||!existsSync(target)||!lstatSync(target).isFile()||!realpathSync(target).startsWith(realpathSync(folder)+path.sep)))throw new Error('Only installed app-owned skill documents and references can be read.');
    return target;
  }
  validateReferences(text:string):string[] {
    const input=scheduledRoutineName(text)?text.slice(text.indexOf('\n')+1):text;
    const native=/^\/skill:([a-z0-9]+(?:-[a-z0-9]+)*)(?:\s|$)/.exec(input);
    const names=[...new Set([...skillReferences(input).map(ref=>ref.name),...(native?[native[1]!]:[])])],known=names.map(name=>this.list().find(s=>s.name===name)).filter((s):s is SkillInfo=>!!s);
    for(const record of known)if(!record.installed)throw new Error(`#${record.name} is not installed. Install it in Apps & Skills first.`);
    return known.map(s=>s.id);
  }
  expand(text:string):string {return withSkillContext(text,this.validateReferences(text).map(id=>{const doc=this.document(id);return {name:doc.name,body:`Skill directory: ${path.dirname(this.file(id))}\nResolve bundled reference paths from this directory with read.\n\n${doc.body}`};}));}
  readTool(){return defineTool({name:'read',label:'Read installed skill',description:'Read installed app-owned SKILL.md instructions or their bundled Markdown references using an exact absolute path. No arbitrary files or scripts; use read_file for an approved workspace.',parameters:Type.Object({path:Type.String()}),execute:async(_id,p)=>{
    const requested=path.resolve(p.path);
    for(const record of this.list().filter(s=>s.installed)){
      const file=this.file(record.id);if(requested===file)return {content:[{type:'text' as const,text:this.document(record.id).body}],details:{skill:{name:record.name,revision:record.revision}}};
      for(const name of record.files??[])if(requested===path.join(path.dirname(file),name)){const reference=this.referencePath(record,name);if(lstatSync(reference).size>200000)throw new Error('Skill reference is too large.');return {content:[{type:'text' as const,text:readFileSync(reference,'utf8')}],details:{skill:{name:record.name,revision:record.revision}}};}
    }
    throw new Error('Only installed PiKins SKILL.md documents and bundled references can be read.');
  }});}
}
