import type { ModelInfo, ModelOverrideInfo, ModelRefreshResult } from '../../shared/contracts/ipc.js';
import { ModelSelect, overrideIcon } from './model-select.js';
const node=<K extends keyof HTMLElementTagNameMap>(tag:K,cls='',text='')=>{const item=document.createElement(tag);item.className=cls;item.textContent=text;return item;};
const parse=(value:string):number|null|undefined=>!value.trim()?undefined:/^\d+$/.test(value)&&Number.isSafeInteger(Number(value))&&Number(value)>0?Number(value):null;

export function customOverrides(host:HTMLElement,actions:{send:(name:string,payload?:unknown)=>Promise<unknown>;models:()=>readonly ModelInfo[];changed:()=>Promise<void>}):void {
  const section=node('section','custom-overrides'),heading=node('h3','','Custom overrides'),refresh=ModelSelect.refreshButton('Refresh catalogue');
  const hint=node('p','form-hint','Per-model token limits are saved across restarts and shared by bots and DocFoo inside PiKins. Running work is not interrupted.'),controls=node('div','override-controls');
  const select=node('select');select.id='override-model';const picker=new ModelSelect(select,'Override model');
  const edit=node('button','secondary override-edit');edit.id='edit-model-override';edit.type='button';edit.title='Edit selected model’s token limits';edit.setAttribute('aria-label',edit.title);edit.setAttribute('aria-expanded','false');edit.append(overrideIcon());
  controls.append(picker.element,select,edit,refresh);const editor=node('div','override-editor hidden');editor.id='model-override-editor';edit.setAttribute('aria-controls',editor.id);
  const fields=node('div','form-grid'),context=node('input','input'),output=node('input','input'),baseContext=node('small','form-hint'),baseOutput=node('small','form-hint');
  context.id='override-context-window';output.id='override-max-tokens';
  const field=(label:string,input:HTMLInputElement,note:HTMLElement)=>{const wrapper=node('label','field');wrapper.append(node('span','',label),input,note);return wrapper;};
  for(const input of [context,output]){input.type='number';input.inputMode='numeric';input.min='1';input.step='1';}
  fields.append(field('Context window (tokens)',context,baseContext),field('Maximum output tokens',output,baseOutput));
  const buttons=node('div','button-row'),save=node('button','primary','Save overrides'),reset=node('button','secondary','Reset token limits');save.id='save-model-override';reset.id='reset-model-override';buttons.append(save,reset);
  const status=node('p','form-hint override-status');status.setAttribute('role','status');
  editor.append(fields,node('p','form-hint','Leave a field blank to use its catalogue default. These limits describe model capabilities; increasing them does not increase the provider’s actual limits.'),buttons);
  section.append(heading,hint,controls,editor,status);host.append(section);
  let records:ModelOverrideInfo[]=[],generation=0,saving=false,baseline='',dirty=false;
  const current=()=>records.find(item=>item.key===select.value);
  const check=()=>{const model=current(),c=parse(context.value),o=parse(output.value),valid=!!model&&c!==null&&o!==null&&(o??model.defaults.maxTokens)<=(c??model.defaults.contextWindow);
    const draft=JSON.stringify([context.value,output.value]);dirty=draft!==baseline;save.disabled=saving||!valid||!dirty;reset.disabled=saving||!model||Object.keys(model.override).length===0;context.setAttribute('aria-invalid',String(c===null));output.setAttribute('aria-invalid',String(o===null));
    if(dirty)status.textContent=valid?'Unsaved token limits.':c===null||o===null?'Use positive whole-number token limits.':'Maximum output tokens cannot exceed the context window.';
  };
  const draw=(keepDraft=false)=>{const model=current();edit.disabled=!model||saving;context.disabled=output.disabled=saving||!model;
    baseContext.textContent=model?`Catalogue default: ${model.defaults.contextWindow.toLocaleString()}`:'';baseOutput.textContent=model?`Catalogue default: ${model.defaults.maxTokens.toLocaleString()}`:'';
    context.placeholder=model?String(model.defaults.contextWindow):'';output.placeholder=model?String(model.defaults.maxTokens):'';
    if(!keepDraft){context.value=model?.override.contextWindow===undefined?'':String(model.override.contextWindow);output.value=model?.override.maxTokens===undefined?'':String(model.override.maxTokens);baseline=JSON.stringify([context.value,output.value]);dirty=false;status.textContent=model?'':actions.models().length?'Select model to edit its token limits.':'Connect a provider in Providers to edit its models.';}
    check();
  };
  const load=async(keepDraft=false)=>{const stamp=++generation;
    const models=actions.models();select.disabled=!models.length;picker.setModels(models,models.length?'Select model':'Connect a provider first');
    try{const data=await actions.send('models:overrides');if(!section.isConnected||stamp!==generation)return;records=data as ModelOverrideInfo[];draw(keepDraft&&dirty);}
    catch(error){if(section.isConnected&&stamp===generation){status.textContent=error instanceof Error?error.message:String(error);edit.disabled=true;}}
  };
  select.onchange=()=>draw();context.oninput=output.oninput=check;
  edit.onclick=()=>{const open=editor.classList.contains('hidden');editor.classList.toggle('hidden',!open);edit.setAttribute('aria-expanded',String(open));if(open)context.focus();};
  const persist=async(value:unknown)=>{const key=select.value;if(!key||saving)return;saving=true;check();edit.disabled=select.disabled=context.disabled=output.disabled=true;
    try{const result=await actions.send('models:override-set',{key,override:value}) as ModelRefreshResult;dirty=false;await actions.changed();await load();status.textContent=result.errors.length||result.aborted?'Saved, but local model reload reported a problem. Refresh the catalogue to retry.':'Saved. Bots and DocFoo will use these limits at their next safe request.';}
    catch(error){status.textContent=error instanceof Error?error.message:String(error);}
    finally{saving=false;select.disabled=!actions.models().length;picker.sync();edit.disabled=!current();context.disabled=output.disabled=!current();check();}
  };
  save.onclick=()=>{check();if(!save.disabled)void persist({contextWindow:parse(context.value),maxTokens:parse(output.value)});};reset.onclick=()=>void persist({});
  picker.reload=()=>void load(true);void load();
}
