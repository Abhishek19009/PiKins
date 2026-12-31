import type { DocfooDecisionState } from '../../shared/docfoo/docfoo-decision.js';

export function docfooDecisionSettings(host:HTMLElement,send:(action:string,payload?:unknown)=>Promise<unknown>,providers:()=>void):void {
  const node=<K extends keyof HTMLElementTagNameMap>(tag:K,cls='',text='')=>{const element=document.createElement(tag);element.className=cls;element.textContent=text;return element;};
  const card=node('section','settings-section');card.setAttribute('aria-label','DocFoo decision model');
  const select=node('select','input');select.id='docfoo-decision-model';select.setAttribute('aria-label','Decision model · OpenRouter only');select.disabled=true;
  const label=node('label','docfoo-field','Decision model · OpenRouter only');label.htmlFor=select.id;label.append(select);
  const save=node('button','primary','Save decision model'),refresh=node('button','secondary','Refresh models'),connect=node('button','text-button','Configure OpenRouter'),actions=node('div','button-row'),status=node('p','form-hint');
  save.id='save-docfoo-decision';refresh.id='refresh-docfoo-decisions';connect.id='docfoo-configure-openrouter';status.id='docfoo-decision-status';status.setAttribute('role','status');status.setAttribute('aria-live','polite');save.disabled=true;connect.onclick=providers;
  let saved='',models:DocfooDecisionState['models']=[],busy=false;
  const update=()=>{select.disabled=busy||!models.length;refresh.disabled=busy;save.disabled=busy||select.value===saved||!models.some(model=>model.id===select.value);};
  select.onchange=()=>{status.textContent='';update();};
  const draw=(state:DocfooDecisionState)=>{
    const chosen=select.value;saved=state.model;models=state.models;
    select.replaceChildren(...models.map(model=>new Option(`${model.name} · ${model.id}`,model.id)));
    if(!models.some(model=>model.id===saved)){const missing=new Option(`${saved} · saved selection (not in current catalogue)`,saved);missing.disabled=true;select.add(missing);}
    select.value=models.some(model=>model.id===chosen)?chosen:saved;
    status.textContent=state.error??`${state.configured?'OpenRouter connected.':'OpenRouter is not configured.'} ${models.length} decision models${state.updatedAt?` · refreshed ${new Date(state.updatedAt).toLocaleString()}`:''}.`;
    update();
  };
  const load=async(force=false)=>{
    busy=true;update();status.textContent='Loading decision models…';
    try{let state=await send(force?'docfoo:decision-refresh':'docfoo:decision-state') as DocfooDecisionState;if(!card.isConnected)return;draw(state);
      if(!force&&!state.updatedAt){state=await send('docfoo:decision-refresh') as DocfooDecisionState;if(card.isConnected)draw(state);}
    }catch(error){if(card.isConnected)status.textContent=error instanceof Error?error.message:String(error);}
    finally{busy=false;if(card.isConnected)update();}
  };
  refresh.onclick=()=>void load(true);
  save.onclick=async()=>{
    if(save.disabled)return;const model=select.value;busy=true;update();
    try{await send('docfoo:decision-model',{model});saved=model;status.textContent='Saved.';}
    catch(error){status.textContent=error instanceof Error?error.message:String(error);}
    finally{busy=false;update();}
  };
  actions.append(save,refresh,connect);
  card.append(node('h3','','DocFoo decision model'),label,actions,status);host.append(card);
  void load();
}
