import type { SkillInfo, SkillDocument } from '../../shared/contracts/ipc.js';
import { skillLogo } from './skill-autocomplete.js';
import { markdown } from '../chat/markdown.js';
import type { DialogOptions } from '../../shared/contracts/ipc.js';
const el=<K extends keyof HTMLElementTagNameMap>(tag:K,cls='',text='')=>{const node=document.createElement(tag);node.className=cls;node.textContent=text;return node;};
export interface SkillUIActions {
  send:(name:string,payload?:unknown)=>Promise<unknown>;
  open:(title:string,create:(body:HTMLElement)=>void,cls?:string)=>void;
  reopen:()=>void;refresh:()=>Promise<void>;notify:(text:string)=>void;
  catalog:()=>readonly SkillInfo[];
  confirm:(options:DialogOptions)=>Promise<boolean>;
}
export class SkillsCatalogue {
  constructor(private actions:SkillUIActions){}
  draw(host:HTMLElement):void {
    host.className='skills-catalogue';host.replaceChildren();const controls=el('div','skill-catalogue-controls'),search=el('input','input skill-search'),create=el('button','primary','New Skill'),importButton=el('button','secondary','Import Markdown');search.placeholder='Search skills';search.setAttribute('aria-label','Search skills');controls.append(search,create,importButton);
    const hint=el('p','plugin-helper','App-owned skills for every bot. Install adds the short description to context; full instructions load only when needed or requested with #name. No terminal Pi folders are accessed.'),grid=el('div','plugin-grid skill-grid');host.append(controls,hint,grid);
    create.onclick=()=>this.editor();importButton.onclick=async()=>{importButton.disabled=true;try{const doc=await this.actions.send('skills:import') as SkillDocument|null;if(doc)this.editor(undefined,doc);}catch(e){this.actions.notify(String(e));}finally{importButton.disabled=false;}};
    const draw=()=>{grid.replaceChildren();const query=search.value.trim().toLowerCase(),skills=this.actions.catalog().filter(s=>`${s.name} ${s.description}`.toLowerCase().includes(query)).sort((a,b)=>a.name.localeCompare(b.name));
      if(!skills.length){grid.append(el('p','plugin-helper',query?'No matching skills.':'Your catalogue is empty. Create a skill or import a native SKILL.md document.'));return;}
      for(const skill of skills){const card=el('section','plugin-card skill-card');card.dataset.skillId=skill.id;card.dataset.skillName=skill.name;const heading=el('div','plugin-card-heading'),labels=el('div','plugin-card-labels');labels.append(el('strong','',`#${skill.name}`),el('small','',skill.plugin==='marimo'?`Marimo-managed · ${skill.installed?'all bots':'plugin disabled'}`:skill.installed?(skill.manualOnly?'Installed · explicit use only':'Installed · all bots'):'Not installed'));heading.append(skillLogo(skill),labels);const description=el('p','skill-description',skill.description);description.title=skill.description;
        const details=el('details','skill-details'),summary=el('summary','','Skill details'),content=el('div','skill-instructions');details.append(summary,content);let loaded=false;details.ontoggle=()=>{if(!details.open||loaded)return;loaded=true;content.textContent='Loading instructions…';void this.actions.send('skills:document',{id:skill.id}).then(doc=>{if(content.isConnected)content.replaceChildren(markdown((doc as SkillDocument).body));}).catch(e=>{loaded=false;content.textContent=String(e);});};
        const buttons=el('div','button-row'),install=el('button',skill.installed?'secondary':'primary',skill.installed?'Uninstall':'Install'),edit=el('button','secondary','Edit'),remove=el('button','danger','Delete'),exportButton=el('button','secondary','Export');
        install.onclick=()=>{void this.mutate('skills:install',{id:skill.id,installed:!skill.installed},install).finally(()=>{install.textContent=skill.installed?'Uninstall':'Install';});};edit.onclick=async()=>{try{const doc=await this.actions.send('skills:document',{id:skill.id}) as SkillDocument;this.editor(skill,doc);}catch(e){this.actions.notify(String(e));}};
        remove.onclick=async()=>{if(await this.actions.confirm({title:`Delete #${skill.name}?`,message:'The Markdown file is removed, but old chats and instructions already loaded into them are kept.',confirmLabel:'Delete skill',danger:true}))await this.mutate('skills:delete',{id:skill.id},remove);};
        exportButton.onclick=async()=>{exportButton.disabled=true;try{if(await this.actions.send('skills:export',{id:skill.id}))this.actions.notify('Skill exported.');}catch(e){this.actions.notify(String(e));}finally{exportButton.disabled=false;}};if(skill.plugin){const copy=el('button','secondary','Editable copy');copy.onclick=()=>void this.mutate('skills:copy',{id:skill.id},copy);buttons.append(copy,exportButton);}else buttons.append(install,edit,remove,exportButton);card.append(heading,description,details,buttons);grid.append(card);
      }
    };search.oninput=draw;draw();
  }
  private async mutate(name:string,payload:unknown,button:HTMLButtonElement){button.disabled=true;try{await this.actions.send(name,payload);await this.actions.refresh();this.actions.reopen();}catch(e){this.actions.notify(e instanceof Error?e.message:String(e));}finally{button.disabled=false;}}
  editor(record?:SkillInfo,document?:SkillDocument):void {
    this.actions.open(record?`Edit #${record.name}`:document?'Review imported skill':'New Skill',body=>{
      const tabs=el('div','settings-tabs skill-editor-tabs'),guided=el('button','settings-tab active','Fields'),rawTab=el('button','settings-tab','Raw Markdown');tabs.append(guided,rawTab);
      const fields=el('div','skill-fields'),name=el('input','input skill-name'),description=el('input','input skill-description-input'),instructions=el('textarea','input skill-body'),raw=el('textarea','input skill-raw'),status=el('p','skill-editor-status'),footer=el('div','button-row'),back=el('button','secondary','Back to catalogue'),save=el('button','primary','Save skill');
      const field=(label:string,input:HTMLElement)=>{const wrapper=el('label','field');wrapper.append(el('span','',label),input);return wrapper;};name.maxLength=64;description.maxLength=1024;instructions.maxLength=raw.maxLength=200000;instructions.rows=12;raw.rows=20;name.placeholder='pdf-scan';description.placeholder='One short description: what this skill does and when to use it.';instructions.placeholder='Markdown workflow instructions';
      name.value=document?.name??'';description.value=document?.description.replace(/\s+/g,' ')??'';instructions.value=document?.body??'# Skill instructions\n\nDescribe the workflow and the existing tools it uses.\n';raw.value=document?.markdown??'---\nname: new-skill\ndescription: ""\n---\n';raw.classList.add('hidden');fields.append(field('Name',name),field('Description',description),field('Skill details (Markdown)',instructions));status.setAttribute('role','alert');footer.append(back,save);body.append(tabs,el('p','form-hint','Native Pi Markdown, stored only in app data. Unknown frontmatter is preserved. A skill does not bypass permissions or add executable tools.'),fields,raw,status,footer);
      const signature=()=>JSON.stringify([name.value,description.value,instructions.value]);
      let mode:'guided'|'raw'='guided',saving=false,switching=false,id=record?.id,revision=record?.revision,lastGuided=document?signature():'';
      const busy=()=>{for(const control of [guided,rawTab,save,name,description,instructions,raw])control.disabled=saving||switching;};
      const getRaw=async()=>mode!=='guided'||signature()===lastGuided?raw.value:await this.actions.send('skills:compose',{markdown:raw.value,name:name.value.trim(),description:description.value.trim(),body:instructions.value}) as string;
      const switchMode=async(next:'guided'|'raw')=>{
        if(switching||saving||next===mode)return;switching=true;busy();
        try{
          const value=await getRaw();if(!body.isConnected)return;
          if(next==='guided'){
            const doc=await this.actions.send('skills:draft',{markdown:value}) as SkillDocument;if(!body.isConnected)return;
            name.value=doc.name;description.value=doc.description.replace(/\s+/g,' ');instructions.value=doc.body;lastGuided=signature();
          }
          raw.value=value;mode=next;fields.classList.toggle('hidden',next!=='guided');raw.classList.toggle('hidden',next!=='raw');
          guided.classList.toggle('active',next==='guided');rawTab.classList.toggle('active',next==='raw');status.textContent='';
        }catch(e){status.textContent=e instanceof Error?e.message:String(e);}
        finally{switching=false;busy();}
      };
      guided.onclick=()=>void switchMode('guided');rawTab.onclick=()=>void switchMode('raw');back.onclick=this.actions.reopen;
      save.onclick=async()=>{if(saving||switching)return;saving=true;busy();status.textContent='';try{
        let value=await getRaw(),doc=await this.actions.send('skills:parse',{markdown:value}) as SkillDocument;
        const duplicate=this.actions.catalog().find(s=>s.name===doc.name&&s.id!==id);
        if(duplicate){
          if(duplicate.plugin)throw new Error('This name belongs to a bundled managed skill. Rename your draft or use Editable copy in the catalogue.');
          if(record)throw new Error('Another skill already has this name. Choose a different name.');
          if(!await this.actions.confirm({title:`Replace #${doc.name}?`,message:'A skill with this name already exists. Replacing it retains its logo and install status. Cancel to save a renamed copy instead.',confirmLabel:'Replace skill',danger:true})){
            let index=2,copy='';do{copy=`${doc.name.slice(0,60)}-${index++}`;}while(this.actions.catalog().some(s=>s.name===copy));name.value=copy;raw.value=await this.actions.send('skills:compose',{markdown:value,name:copy,description:doc.description,body:doc.body}) as string;status.textContent=`Renamed draft to #${copy}. Review it, then click Save to create the copy.`;return;
          }id=duplicate.id;revision=duplicate.revision;
        }
        await this.actions.send('skills:save',{id,revision,markdown:value});await this.actions.refresh();this.actions.reopen();
      }catch(e){status.textContent=e instanceof Error?e.message:String(e);}finally{saving=false;busy();}};
    },'skill-editor');
  }
}
